/** Orders, the payment step and applying a paid order to a licence. */
import mongoose from 'mongoose';
import { SmartOrder, SmartPayment, SmartSettings } from '../models/SmartQrCommerce.js';
import { SmartCode, SmartLicence } from '../models/SmartQrCodes.js';
import User from '../models/User.js';
import { PENDING_ORDER_MINUTES, testPaymentsEnabled } from '../config/smart-qr.config.js';
import { HttpError, addTerm, plainSlots, text } from '../utils/smart-qr.util.js';
import { CartInput, Quote, buildQuote, getSettings } from './smart-qr-catalog.service.js';

export const nextOrderNo = async (): Promise<string> => {
    await getSettings();
    const s = await SmartSettings.findOneAndUpdate({ singleton: 'smart-qr' }, { $inc: { order_counter: 1 } }, { new: true });
    return `SQ${new Date().getFullYear()}-${String(s!.order_counter).padStart(5, '0')}`;
};

const nextInvoiceNo = async (): Promise<string> => {
    const s = await SmartSettings.findOneAndUpdate({ singleton: 'smart-qr' }, { $inc: { invoice_counter: 1 } }, { new: true });
    return `${s!.tax?.invoice_prefix ?? ''}${String(s!.invoice_counter).padStart(5, '0')}`;
};

export const orderDto = (o: any) => ({
    id: String(o._id),
    order_no: o.order_no,
    source: o.source,
    kind: o.kind,
    status: o.status,
    licence_id: o.licence_id ? String(o.licence_id) : null,
    term: o.term,
    slots: plainSlots(o.slots),
    upgrade: o.upgrade,
    lines: o.lines,
    amounts: o.amounts,
    offer: o.offer,
    coupon_code: o.coupon_code,
    tax: o.tax,
    billing: o.billing,
    invoice_no: o.invoice_no,
    payment_mode: o.payment_mode,
    payment_reference: o.payment_reference,
    paid_at: o.paid_at,
    note: o.source === 'online' ? '' : o.note,
    fulfilment_error: o.fulfilment_error,
    created_at: o.created_at,
    /** A pending order can only be paid for a limited time. */
    payable_until: o.status === 'pending' ? new Date(o.created_at.getTime() + PENDING_ORDER_MINUTES * 60_000) : null,
});

export interface CheckoutInput extends CartInput {
    accept_policy?: unknown;
    billing?: { company?: unknown; gstin?: unknown; phone?: unknown };
    /** The total the customer was shown. If prices changed since, we stop and show the new one. */
    expected_total?: unknown;
}

export const createOrder = async (userId: string, input: CheckoutInput) => {
    if (input.accept_policy !== true) throw new HttpError('Please accept the purchase policy to continue.');
    const user = await User.findById(userId).select('name email');
    if (!user) throw new HttpError('Please sign in again.', 401);

    const quote: Quote = await buildQuote(input, userId);
    if (quote.coupon_error) throw new HttpError(quote.coupon_error);
    if (input.expected_total !== undefined && Math.abs(Number(input.expected_total) - quote.amounts.total) > 0.001) {
        throw new HttpError('The price has changed. Please review the new total and try again.', 409);
    }

    const settings = await getSettings();
    const gstin = text(input.billing?.gstin, 15, 'GSTIN').toUpperCase();
    if (gstin && !/^[0-9A-Z]{15}$/.test(gstin)) throw new HttpError('GSTIN must be 15 letters and numbers.');

    const order = await SmartOrder.create({
        order_no: await nextOrderNo(),
        user_id: userId,
        source: 'online',
        kind: quote.kind,
        licence_id: quote.licence_id,
        package_id: quote.package_id,
        term: quote.term,
        slots: quote.slots,
        upgrade: quote.upgrade,
        lines: quote.lines,
        amounts: quote.amounts,
        offer: quote.offer,
        coupon_code: quote.coupon?.code ?? null,
        tax: quote.tax,
        billing: {
            name: user.name,
            email: user.email,
            phone: text(input.billing?.phone, 20, 'Phone'),
            ...(settings.tax?.ask_customer_gstin
                ? { company: text(input.billing?.company, 120, 'Company name'), gstin }
                : {}),
        },
    });

    // Nothing to pay (e.g. a 100% coupon): complete it straight away.
    if (quote.amounts.total <= 0) {
        return orderDto(await markPaid(String(order._id), { provider: 'free', providerRef: order.order_no, mode: 'free' }));
    }
    return orderDto(order);
};

/** Makes the licence change for an order that has just been paid. */
const applyOrder = async (order: any): Promise<void> => {
    const now = new Date();

    if (order.kind === 'new') {
        const starts: Date = order.$locals?.starts_at ?? now;
        const licence = await SmartLicence.create({
            user_id: order.user_id,
            order_id: order._id,
            slots: plainSlots(order.slots),
            used: { basic: 0, count: 0, analytics: 0 },
            term: order.term,
            starts_at: starts,
            expires_at: order.$locals?.expires_at ?? addTerm(starts, order.term),
            renewal_price: order.amounts.list,
        });
        order.licence_id = licence._id;
        return;
    }

    const licence = await SmartLicence.findOne({ _id: order.licence_id, status: 'active' });
    if (!licence) throw new HttpError('The plan for this order no longer exists.');

    if (order.kind === 'renew') {
        // Still running: add the term after the current end. Already expired: start again today.
        const base = licence.expires_at > now ? licence.expires_at : now;
        const sameTerm = (licence.term as any).key === order.term.key;
        licence.expires_at = order.$locals?.expires_at ?? addTerm(base, order.term);
        if (!sameTerm || order.source === 'admin') {
            licence.term = order.term;
            licence.renewal_price = order.amounts.list;
        }
        await licence.save();
        return;
    }

    // Upgrade: move slots (and optionally one existing QR) to a higher level.
    const { from, to, qty, qr_id } = order.upgrade;
    const guard: Record<string, unknown> = { _id: licence._id, [`slots.${from}`]: { $gte: qty } };
    const inc: Record<string, number> = {
        [`slots.${from}`]: -qty,
        [`slots.${to}`]: qty,
        renewal_price: order.amounts.list,
    };
    if (qr_id) {
        const qr = await SmartCode.findOne({ _id: qr_id, licence_id: licence._id, level: from });
        if (!qr) throw new HttpError('The QR for this upgrade has changed.');
        inc[`used.${from}`] = -1;
        inc[`used.${to}`] = 1;
    } else if (from !== 'basic') {
        guard.$expr = { $gte: [{ $subtract: [`$slots.${from}`, { $ifNull: [`$used.${from}`, 0] }] }, qty] };
    }
    const updated = await SmartLicence.updateOne(guard, { $inc: inc });
    if (!updated.modifiedCount) throw new HttpError('Those slots are no longer free to upgrade.');
    if (qr_id) await SmartCode.updateOne({ _id: qr_id }, { $set: { level: to } });
};

export interface PaymentDetails {
    provider: string;
    providerRef: string;
    mode?: string;
    reference?: string;
    raw?: unknown;
    paidAt?: Date;
    issueInvoice?: boolean;
    startsAt?: Date | null;
    expiresAt?: Date | null;
}

/**
 * The ONLY way an order becomes paid and a licence changes. A real gateway adapter must call this from its
 * signature-verified webhook. Safe to call twice: only the call that flips pending -> paid applies the order.
 */
export const markPaid = async (orderId: string, payment: PaymentDetails) => {
    const paidAt = payment.paidAt ?? new Date();
    const order = await SmartOrder.findOneAndUpdate(
        { _id: orderId, status: 'pending' },
        {
            $set: {
                status: 'paid',
                paid_at: paidAt,
                payment_mode: payment.mode ?? payment.provider,
                payment_reference: payment.reference ?? payment.providerRef,
            },
        },
        { new: true }
    );
    if (!order) {
        const existing = await SmartOrder.findById(orderId);
        if (existing?.status === 'paid') return existing;
        throw new HttpError('This order can no longer be paid.', 409);
    }

    await SmartPayment.create({
        order_id: order._id,
        user_id: order.user_id,
        provider: payment.provider,
        provider_ref: payment.providerRef,
        amount: (order.amounts as any).total,
        status: 'paid',
        mode: payment.mode ?? null,
        reference: payment.reference ?? null,
        raw: payment.raw ?? null,
    });

    if (payment.startsAt) order.$locals.starts_at = payment.startsAt;
    if (payment.expiresAt) order.$locals.expires_at = payment.expiresAt;
    try {
        await applyOrder(order);
    } catch (error) {
        // The money is recorded, so never lose the order: flag it for an admin.
        order.fulfilment_error = (error as Error).message;
        console.error(`Smart QR order ${order.order_no} paid but not applied:`, error);
    }
    if (payment.issueInvoice !== false && !order.invoice_no) order.invoice_no = await nextInvoiceNo();
    await order.save();
    return order;
};

export const ownedOrder = async (userId: string, orderId: string) => {
    if (!mongoose.isValidObjectId(orderId)) throw new HttpError('Order not found.', 404);
    const order = await SmartOrder.findOne({ _id: orderId, user_id: userId });
    if (!order) throw new HttpError('Order not found.', 404);
    return order;
};

export const listOrders = async (userId: string) =>
    (await SmartOrder.find({ user_id: userId }).sort({ created_at: -1 }).limit(100)).map(orderDto);

/** DUMMY payment, standing in until a gateway is chosen. Disabled unless testPaymentsEnabled(). */
export const testPay = async (userId: string, orderId: string, outcome: unknown) => {
    if (!testPaymentsEnabled()) throw new HttpError('Online payment is not available yet. Please contact us.', 503);
    const order = await ownedOrder(userId, orderId);
    if (order.status === 'paid') return orderDto(order);
    if (order.status !== 'pending') throw new HttpError('This order can no longer be paid.', 409);
    if (Date.now() - (order as any).created_at.getTime() > PENDING_ORDER_MINUTES * 60_000) {
        order.status = 'cancelled';
        await order.save();
        throw new HttpError('This order timed out. Please start again to get current prices.', 409);
    }
    if (outcome === 'failure') {
        await SmartPayment.create({
            order_id: order._id, user_id: userId, provider: 'test', provider_ref: `test_${order.order_no}`,
            amount: (order.amounts as any).total, status: 'failed',
        });
        throw new HttpError('Test payment failed. You have not been charged; you can try again.', 402);
    }
    return orderDto(await markPaid(orderId, { provider: 'test', providerRef: `test_${order.order_no}`, mode: 'test' }));
};

export const cancelOwnOrder = async (userId: string, orderId: string) => {
    await ownedOrder(userId, orderId);
    const order = await SmartOrder.findOneAndUpdate(
        { _id: orderId, user_id: userId, status: 'pending' },
        { $set: { status: 'cancelled' } },
        { new: true }
    );
    if (!order) throw new HttpError('Only unpaid orders can be cancelled.', 409);
    return orderDto(order);
};
