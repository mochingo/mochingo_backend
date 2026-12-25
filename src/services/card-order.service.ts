/**
 * Buying and renewing template subscriptions: orders, payment results and activation.
 *
 * Safety rules (each one has a test):
 *  - A payment result is accepted only after the provider has verified it (signature) and only for the exact
 *    amount of the order.
 *  - `markPaid` is the only way an order becomes paid. The order flips pending -> paid in one atomic update, so of
 *    any number of identical requests only one wins; the others just see "already paid".
 *  - The subscription is extended by a second atomic claim (`applied_at`), plus a unique index on the history
 *    table, so a paid order can never extend a subscription twice.
 *  - A paid gateway reference can be recorded once, across all orders (unique index).
 */
import mongoose from 'mongoose';
import { CardOrderCounter, CardTemplateOrder, CardTemplatePayment, ICardTemplateOrder } from '../models/CardTemplateOrder.js';
import CardTemplate from '../models/CardTemplate.js';
import CardSubscriptionEvent from '../models/CardSubscriptionEvent.js';
import { subscriptionStatus } from '../models/CardTemplateSubscription.js';
import { PENDING_CARD_ORDER_MINUTES, getTemplateDefinition } from '../config/card-studio.config.js';
import { HttpError } from '../utils/smart-qr.util.js';
import { activeProvider, getProvider, PaymentEvent } from '../payments/index.js';
import {
    Actor,
    applyPeriod,
    ensureTemplatesSeeded,
    extendPeriod,
    getSubscription,
    logEvent,
    snapshot,
} from './card-subscription.service.js';

export const nextOrderNo = async (): Promise<string> => {
    const row = await CardOrderCounter.findOneAndUpdate({ _id: 'card-order' }, { $inc: { seq: 1 } }, { upsert: true, new: true });
    return `CT${new Date().getFullYear()}-${String(row!.seq).padStart(5, '0')}`;
};

export const orderDto = (o: any) => ({
    id: String(o._id),
    order_no: o.order_no as string,
    user_id: String(o.user_id?._id ?? o.user_id),
    template_key: o.template_key as string,
    template_name: getTemplateDefinition(o.template_key)?.name ?? (o.template_key as string),
    kind: o.kind as 'purchase' | 'renewal',
    status: o.status as 'pending' | 'paid' | 'cancelled',
    source: o.source as 'online' | 'admin',
    amount: o.amount as number,
    currency: o.currency as string,
    duration_days: o.duration_days as number,
    provider: o.provider as string,
    payment_mode: (o.payment_mode ?? null) as string | null,
    payment_reference: (o.payment_reference ?? null) as string | null,
    paid_at: (o.paid_at ?? null) as Date | null,
    /** Paid but the subscription was not extended (rare): an admin can re-apply it. */
    needs_attention: o.status === 'paid' && !o.applied_at,
    fulfilment_error: (o.fulfilment_error ?? null) as string | null,
    note: (o.note ?? '') as string,
    created_at: o.created_at as Date,
    payable_until:
        o.status === 'pending' ? new Date(new Date(o.created_at).getTime() + PENDING_CARD_ORDER_MINUTES * 60_000) : null,
});

const isOrderExpired = (o: ICardTemplateOrder): boolean =>
    o.status === 'pending' && Date.now() - new Date(o.created_at).getTime() > PENDING_CARD_ORDER_MINUTES * 60_000;

const toActor = (userId: string, name = 'Customer'): Actor => ({ kind: 'customer', id: userId, name });

// ─── Creating an online order ────────────────────────────────────────────────

export const createOnlineOrder = async (userId: string, templateKey: string, actorName = 'Customer') => {
    await ensureTemplatesSeeded();
    const def = getTemplateDefinition(templateKey);
    if (!def || def.tier !== 'premium') throw new HttpError('This template cannot be bought.', 404);

    const template = await CardTemplate.findOne({ key: templateKey });
    if (!template) throw new HttpError('Template not found.', 404);
    if (!template.is_enabled) throw new HttpError('This template is not available for purchase right now.', 409);
    if (!(template.price > 0)) throw new HttpError('This template cannot be bought online yet. Please contact us.', 409);

    const provider = activeProvider();
    if (!provider) throw new HttpError('Online payment is not available yet. Please contact us.', 503);

    const existing = await getSubscription(userId, templateKey);
    if (existing?.revoked_at) {
        throw new HttpError('Access to this template is switched off for your account. Please contact support.', 409);
    }

    // One open order per template: starting again replaces the earlier unpaid one.
    await CardTemplateOrder.updateMany(
        { user_id: userId, template_key: templateKey, status: 'pending' },
        { $set: { status: 'cancelled', note: 'Replaced by a newer order' } }
    );

    const order = await CardTemplateOrder.create({
        order_no: await nextOrderNo(),
        user_id: userId,
        template_key: templateKey,
        kind: existing ? 'renewal' : 'purchase',
        source: 'online',
        amount: template.price,
        currency: template.currency,
        duration_days: template.subscription_days,
        provider: provider.name,
        created_by: userId,
    });

    const checkout = await provider.createCheckout({
        id: String(order._id),
        order_no: order.order_no,
        amount: order.amount,
        currency: order.currency,
    });
    order.provider_ref = checkout.provider_ref;
    await order.save();

    void actorName;
    return { order: orderDto(order), checkout: checkout.client };
};

// ─── Payment results ─────────────────────────────────────────────────────────

/**
 * Applies a verified payment result. The one entry point a provider's route (dummy now, Cashfree's webhook
 * later) calls once it has checked the signature.
 */
export const processPaymentEvent = async (event: PaymentEvent) => {
    if (!mongoose.isValidObjectId(event.order_id)) throw new HttpError('Order not found.', 404);
    const order = await CardTemplateOrder.findById(event.order_id);
    if (!order) throw new HttpError('Order not found.', 404);
    if (order.provider !== event.provider) throw new HttpError('This payment does not belong to this order.', 400);
    if (Math.abs(order.amount - event.amount) > 0.001) throw new HttpError('The amount paid does not match the order.', 400);

    if (event.outcome === 'paid') return markPaid(order, event);

    if (order.status === 'paid') return orderDto(order); // a late failure notice must never undo a paid order
    if (order.status === 'cancelled') throw new HttpError('This order was cancelled.', 409);

    await CardTemplatePayment.create({
        order_id: order._id,
        user_id: order.user_id,
        template_key: order.template_key,
        provider: event.provider,
        provider_ref: event.provider_ref,
        amount: order.amount,
        currency: order.currency,
        status: event.outcome,
        mode: event.mode ?? null,
        reason: event.reason ?? null,
        raw: event.raw ?? null,
    });
    if (event.outcome === 'cancelled') {
        const cancelled = await CardTemplateOrder.findOneAndUpdate(
            { _id: order._id, status: 'pending' },
            { $set: { status: 'cancelled', note: 'Cancelled during payment' } },
            { new: true }
        );
        return orderDto(cancelled ?? order);
    }
    // Failed: the order stays open so the customer can try again until it times out.
    return orderDto(order);
};

export const markPaid = async (
    order: ICardTemplateOrder,
    payment: { provider: string; provider_ref: string; mode?: string; reference?: string; raw?: unknown },
    actor?: Actor
) => {
    if (isOrderExpired(order)) {
        await CardTemplateOrder.updateOne({ _id: order._id, status: 'pending' }, { $set: { status: 'cancelled', note: 'Expired' } });
        throw new HttpError('This order has expired. Please start again.', 409);
    }

    const paid = await CardTemplateOrder.findOneAndUpdate(
        { _id: order._id, status: 'pending' },
        {
            $set: {
                status: 'paid',
                paid_at: new Date(),
                payment_mode: payment.mode ?? payment.provider,
                payment_reference: payment.reference ?? payment.provider_ref,
            },
        },
        { new: true }
    );

    if (!paid) {
        const current = await CardTemplateOrder.findById(order._id);
        if (current?.status === 'paid') return orderDto(current); // a repeat of a payment already processed
        throw new HttpError('This order can no longer be paid.', 409);
    }

    try {
        await CardTemplatePayment.create({
            order_id: paid._id,
            user_id: paid.user_id,
            template_key: paid.template_key,
            provider: payment.provider,
            provider_ref: payment.provider_ref,
            amount: paid.amount,
            currency: paid.currency,
            status: 'paid',
            mode: payment.mode ?? null,
            raw: payment.raw ?? null,
        });
    } catch (error: any) {
        if (error?.code === 11000) {
            // This gateway reference was already used for another order: undo and refuse.
            await CardTemplateOrder.updateOne({ _id: paid._id }, { $set: { status: 'pending', paid_at: null } });
            throw new HttpError('This payment has already been used.', 409);
        }
        throw error;
    }

    await applyPaidOrder(paid, actor ?? toActor(String(paid.user_id)));
    return orderDto((await CardTemplateOrder.findById(paid._id)) ?? paid);
};

/**
 * Extends the subscription for a paid order, exactly once. Never throws: the money is already recorded, so a
 * problem is stored on the order for an admin to re-apply, and the customer is not shown an error.
 */
export const applyPaidOrder = async (order: ICardTemplateOrder, actor: Actor): Promise<boolean> => {
    const claimed = await CardTemplateOrder.findOneAndUpdate(
        { _id: order._id, status: 'paid', applied_at: null },
        { $set: { applied_at: new Date(), fulfilment_error: null } },
        { new: true }
    );
    if (!claimed) return false; // already applied (or being applied) by another call

    try {
        const alreadyLogged = await CardSubscriptionEvent.exists({
            order_id: order._id,
            action: { $in: ['purchase', 'renewal'] },
        });
        if (alreadyLogged) return false;

        const result = await applyPeriod(
            String(order.user_id),
            order.template_key,
            (existing, now) => extendPeriod(existing, order.duration_days, now),
            { source: order.source === 'admin' ? 'manual_payment' : 'purchase' }
        );
        await logEvent({
            action: order.kind,
            actor,
            template_key: order.template_key,
            user_id: order.user_id,
            subscription_id: result.after._id,
            order_id: order._id,
            before: snapshot(result.before),
            after: snapshot(result.after),
        });
        return true;
    } catch (error) {
        await CardTemplateOrder.updateOne(
            { _id: order._id },
            { $set: { applied_at: null, fulfilment_error: (error as Error).message.slice(0, 280) } }
        );
        console.error(`Card template order ${order.order_no} was paid but not applied:`, error);
        return false;
    }
};

// ─── Customer actions ────────────────────────────────────────────────────────

const ownedOrder = async (userId: string, orderId: string) => {
    if (!mongoose.isValidObjectId(orderId)) throw new HttpError('Order not found.', 404);
    const order = await CardTemplateOrder.findOne({ _id: orderId, user_id: userId });
    if (!order) throw new HttpError('Order not found.', 404);
    return order;
};

/** Development and test only: the customer pretends to pay. */
export const payWithProvider = async (userId: string, orderId: string, payload: unknown) => {
    const order = await ownedOrder(userId, orderId);
    const provider = getProvider(order.provider);
    if (!provider || !provider.isEnabled()) throw new HttpError('This payment method is not available.', 404);

    let event: PaymentEvent;
    try {
        event = provider.verifyEvent({
            order: {
                id: String(order._id),
                order_no: order.order_no,
                amount: order.amount,
                currency: order.currency,
                provider_ref: order.provider_ref,
            },
            payload,
        });
    } catch (error) {
        throw new HttpError((error as Error).message, 400);
    }
    return processPaymentEvent(event);
};

export const cancelOwnOrder = async (userId: string, orderId: string) => {
    const order = await ownedOrder(userId, orderId);
    const cancelled = await CardTemplateOrder.findOneAndUpdate(
        { _id: order._id, status: 'pending' },
        { $set: { status: 'cancelled', note: 'Cancelled by the customer' } },
        { new: true }
    );
    if (!cancelled) throw new HttpError('Only unpaid orders can be cancelled.', 409);
    return orderDto(cancelled);
};

export const listUserOrders = async (userId: string) =>
    (await CardTemplateOrder.find({ user_id: userId }).sort({ created_at: -1 }).limit(100)).map(orderDto);

/** Used to show whether a template can currently be renewed / re-bought and what state it is in. */
export const subscriptionStatusOf = (sub: any) => (sub ? subscriptionStatus(sub) : null);
