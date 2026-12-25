/**
 * Admin controls for template pricing, access and subscriptions. Every change writes an audit row
 * (card_subscription_events) with who did it, why, and the before/after values.
 */
import mongoose from 'mongoose';
import CardTemplate from '../models/CardTemplate.js';
import CardTemplateSubscription, { subscriptionStatus } from '../models/CardTemplateSubscription.js';
import CardSubscriptionEvent from '../models/CardSubscriptionEvent.js';
import { CardOrderKind, CardTemplateOrder, CardTemplatePayment } from '../models/CardTemplateOrder.js';
import User from '../models/User.js';
import Admin from '../models/Admin.js';
import { CARD_TEMPLATES, MAX_ADMIN_GRANT_DAYS, getTemplateDefinition } from '../config/card-studio.config.js';
import { HttpError } from '../utils/smart-qr.util.js';
import {
    Actor,
    DAY_MS,
    Period,
    applyPeriod,
    ensureTemplatesSeeded,
    extendPeriod,
    logEvent,
    snapshot,
    subscriptionDto,
} from './card-subscription.service.js';
import { applyPaidOrder, nextOrderNo, orderDto } from './card-order.service.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

export const adminActor = async (adminId: string): Promise<Actor> => {
    const admin = await Admin.findById(adminId).select('name email');
    return { kind: 'admin', id: adminId, name: admin?.name || admin?.email || 'Admin' };
};

const dateInput = (value: unknown, label: string): Date | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const d = new Date(value as string);
    if (isNaN(d.getTime())) throw new HttpError(`${label} is not a valid date.`);
    return d;
};

const daysInput = (value: unknown): number | undefined => {
    if (value === undefined || value === null || value === '') return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > MAX_ADMIN_GRANT_DAYS) {
        throw new HttpError(`Days must be a whole number from 1 to ${MAX_ADMIN_GRANT_DAYS}.`);
    }
    return n;
};

const reasonInput = (value: unknown): string => String(value ?? '').trim().slice(0, 300);

const premiumKey = (value: unknown): string => {
    const def = getTemplateDefinition(String(value));
    if (!def) throw new HttpError('Unknown template.', 404);
    if (def.tier !== 'premium') throw new HttpError('Classic is free for everyone. Only premium templates have subscriptions.');
    return def.key;
};

const oid = (value: unknown, label: string): string => {
    if (!mongoose.isValidObjectId(value)) throw new HttpError(`${label} is not valid.`, 404);
    return String(value);
};

// ─── Templates and pricing ───────────────────────────────────────────────────

export const listTemplatesAdmin = async () => {
    await ensureTemplatesSeeded();
    const now = new Date();
    const [rows, counts] = await Promise.all([
        CardTemplate.find().sort({ sort_order: 1 }),
        CardTemplateSubscription.aggregate([
            {
                $group: {
                    _id: '$template_key',
                    active: {
                        $sum: {
                            $cond: [
                                { $and: [{ $eq: [{ $ifNull: ['$revoked_at', null] }, null] }, { $lte: ['$starts_at', now] }, { $gt: ['$expires_at', now] }] },
                                1,
                                0,
                            ],
                        },
                    },
                    expired: {
                        $sum: { $cond: [{ $and: [{ $eq: [{ $ifNull: ['$revoked_at', null] }, null] }, { $lte: ['$expires_at', now] }] }, 1, 0] },
                    },
                    revoked: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$revoked_at', null] }, null] }, 1, 0] } },
                },
            },
        ]),
    ]);
    const byKey = new Map<string, any>(counts.map((c) => [c._id as string, c]));
    return rows.map((t) => {
        const def = CARD_TEMPLATES.find((d) => d.key === t.key);
        const c = byKey.get(t.key);
        return {
            key: t.key,
            name: t.name,
            tier: t.tier,
            description: t.description,
            price: t.price,
            currency: t.currency,
            subscription_days: t.subscription_days,
            is_enabled: t.is_enabled,
            sort_order: t.sort_order,
            capabilities: def?.capabilities ?? [],
            subscribers: { active: c?.active ?? 0, expired: c?.expired ?? 0, revoked: c?.revoked ?? 0 },
        };
    });
};

export const updateTemplate = async (actor: Actor, key: string, body: Record<string, unknown>) => {
    await ensureTemplatesSeeded();
    const def = getTemplateDefinition(key);
    if (!def) throw new HttpError('Template not found.', 404);
    const template = await CardTemplate.findOne({ key });
    if (!template) throw new HttpError('Template not found.', 404);

    const set: Record<string, unknown> = {};
    if (body.price !== undefined) {
        const price = Number(body.price);
        if (!Number.isFinite(price) || price < 0 || price > 1_000_000) throw new HttpError('Price must be between 0 and 1,000,000.');
        set.price = Math.round(price * 100) / 100;
    }
    if (body.is_enabled !== undefined) {
        if (typeof body.is_enabled !== 'boolean') throw new HttpError('is_enabled must be true or false.');
        set.is_enabled = body.is_enabled;
    }
    if (body.subscription_days !== undefined) {
        const days = Number(body.subscription_days);
        if (!Number.isInteger(days) || days < 1 || days > 3650) throw new HttpError('Subscription days must be from 1 to 3650.');
        set.subscription_days = days;
    }
    if (body.description !== undefined) set.description = String(body.description).trim().slice(0, 300);
    if (body.name !== undefined) {
        const name = String(body.name).trim();
        if (!name) throw new HttpError('Name cannot be empty.');
        set.name = name.slice(0, 60);
    }
    if (def.tier === 'free' && ('price' in set || 'is_enabled' in set || 'subscription_days' in set)) {
        throw new HttpError('Classic is always free and always available.');
    }
    if (!Object.keys(set).length) throw new HttpError('Nothing to change.');

    const before = { price: template.price, is_enabled: template.is_enabled, subscription_days: template.subscription_days };
    const updated = await CardTemplate.findOneAndUpdate({ key }, { $set: set }, { new: true });
    const after = { price: updated!.price, is_enabled: updated!.is_enabled, subscription_days: updated!.subscription_days };

    if (before.price !== after.price) {
        await logEvent({ action: 'price_change', actor, template_key: key, before: { price: before.price }, after: { price: after.price } });
    }
    if (before.is_enabled !== after.is_enabled) {
        await logEvent({
            action: after.is_enabled ? 'template_enabled' : 'template_disabled',
            actor,
            template_key: key,
            reason: after.is_enabled ? '' : 'Hidden from new purchases. Existing subscriptions keep working.',
        });
    }
    return (await listTemplatesAdmin()).find((t) => t.key === key);
};

// ─── Subscriptions ───────────────────────────────────────────────────────────

const STATUS_QUERY = (status: string, now: Date): Record<string, unknown> | null => {
    switch (status) {
        case 'active': return { revoked_at: null, starts_at: { $lte: now }, expires_at: { $gt: now } };
        case 'scheduled': return { revoked_at: null, starts_at: { $gt: now } };
        case 'expired': return { revoked_at: null, expires_at: { $lte: now } };
        case 'revoked': return { revoked_at: { $ne: null } };
        default: return null;
    }
};

export const listSubscriptionsAdmin = async (query: Record<string, any>) => {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const now = new Date();
    const filter: Record<string, any> = {};

    const status = String(query.status || 'all');
    Object.assign(filter, STATUS_QUERY(status, now) ?? {});
    if (query.template_key) filter.template_key = String(query.template_key);
    if (query.user_id) filter.user_id = oid(query.user_id, 'User');

    const search = String(query.search || '').trim();
    if (search) {
        const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const users = await User.find({ $or: [{ name: { $regex: safe, $options: 'i' } }, { email: { $regex: safe, $options: 'i' } }] })
            .select('_id')
            .limit(200);
        filter.user_id = { $in: users.map((u) => u._id) };
    }

    const [rows, total, active, expired, revoked, scheduled] = await Promise.all([
        CardTemplateSubscription.find(filter)
            .populate('user_id', 'name email mobile_number')
            .sort({ expires_at: 1 })
            .skip((page - 1) * limit)
            .limit(limit),
        CardTemplateSubscription.countDocuments(filter),
        CardTemplateSubscription.countDocuments(STATUS_QUERY('active', now)!),
        CardTemplateSubscription.countDocuments(STATUS_QUERY('expired', now)!),
        CardTemplateSubscription.countDocuments(STATUS_QUERY('revoked', now)!),
        CardTemplateSubscription.countDocuments(STATUS_QUERY('scheduled', now)!),
    ]);

    return {
        subscriptions: rows.map((r: any) => ({
            ...subscriptionDto(r, now),
            user: r.user_id && r.user_id._id ? { id: String(r.user_id._id), name: r.user_id.name, email: r.user_id.email } : null,
        })),
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit) || 1,
        stats: { active, expired, revoked, scheduled },
    };
};

export const getSubscriptionAdmin = async (id: string) => {
    const sub: any = await CardTemplateSubscription.findById(oid(id, 'Subscription')).populate('user_id', 'name email mobile_number');
    if (!sub) throw new HttpError('Subscription not found.', 404);
    const [events, orders] = await Promise.all([
        CardSubscriptionEvent.find({ user_id: sub.user_id._id, template_key: sub.template_key }).sort({ created_at: -1 }).limit(100),
        CardTemplateOrder.find({ user_id: sub.user_id._id, template_key: sub.template_key }).sort({ created_at: -1 }).limit(100),
    ]);
    return {
        ...subscriptionDto(sub),
        user: { id: String(sub.user_id._id), name: sub.user_id.name, email: sub.user_id.email, mobile_number: sub.user_id.mobile_number },
        events: events.map(eventDto),
        orders: orders.map(orderDto),
    };
};

export const eventDto = (e: any) => ({
    id: String(e._id),
    action: e.action as string,
    template_key: e.template_key as string,
    user_id: e.user_id ? String(e.user_id) : null,
    order_id: e.order_id ? String(e.order_id) : null,
    actor_kind: e.actor_kind as string,
    actor_name: e.actor_name as string,
    reason: e.reason as string,
    before: e.before ?? null,
    after: e.after ?? null,
    created_at: e.created_at as Date,
});

type GrantKind = 'admin_grant' | 'complimentary' | 'manual_payment';
const PAYMENT_MODES = ['cash', 'upi', 'bank_transfer', 'card', 'cheque', 'other'];

/**
 * Gives a customer a template without online payment. Choose ONE way to set the period:
 *  - `expires_at` (optionally `starts_at`): exact dates;
 *  - `starts_at` + `duration_days`: a fresh term from that date;
 *  - `duration_days` alone: adds that many days (from the current expiry if still valid, otherwise from now).
 * `kind` records why: a plain grant, a complimentary gift, or a payment taken outside the app (cash, UPI...).
 */
export const grantSubscription = async (actor: Actor, body: Record<string, any>) => {
    const userId = oid(body.user_id, 'User');
    const key = premiumKey(body.template_key);
    const user = await User.findById(userId).select('_id name email');
    if (!user) throw new HttpError('Customer not found.', 404);

    const kind = (body.kind ?? 'admin_grant') as GrantKind;
    if (!['admin_grant', 'complimentary', 'manual_payment'].includes(kind)) throw new HttpError('Unknown grant type.');

    const days = daysInput(body.duration_days);
    const startsAt = dateInput(body.starts_at, 'Start date');
    const expiresAt = dateInput(body.expires_at, 'Expiry date');
    if (!days && !expiresAt) throw new HttpError('Enter a duration in days or an expiry date.');
    if (days && expiresAt) throw new HttpError('Enter either a duration or an expiry date, not both.');

    let paymentAmount = 0;
    let paymentMode = 'other';
    if (kind === 'manual_payment') {
        paymentAmount = Number(body.payment?.amount);
        if (!Number.isFinite(paymentAmount) || paymentAmount < 0 || paymentAmount > 1_000_000) {
            throw new HttpError('Enter the amount that was paid.');
        }
        paymentMode = String(body.payment?.mode ?? 'other');
        if (!PAYMENT_MODES.includes(paymentMode)) throw new HttpError('Unknown payment method.');
    }

    const plan = (existing: any, now: Date): Period => {
        if (expiresAt) {
            const live = existing && subscriptionStatus({ ...existing.toObject(), revoked_at: null }, now) !== 'expired';
            return { starts_at: startsAt ?? (live ? existing.starts_at : now), expires_at: expiresAt };
        }
        if (startsAt) return { starts_at: startsAt, expires_at: new Date(startsAt.getTime() + days! * DAY_MS) };
        return extendPeriod(existing, days!, now);
    };

    const result = await applyPeriod(userId, key, plan, {
        source: kind === 'admin_grant' ? 'admin_grant' : kind,
        clearRevoke: true,
    });
    const wasRevoked = Boolean(result.before?.revoked_at);

    let orderId: string | null = null;
    if (kind !== 'admin_grant') {
        const termDays = Math.max(1, Math.round((result.after.expires_at.getTime() - result.after.starts_at.getTime()) / DAY_MS));
        const order = await CardTemplateOrder.create({
            order_no: await nextOrderNo(),
            user_id: userId,
            template_key: key,
            kind: (result.before ? 'renewal' : 'purchase') as CardOrderKind,
            status: 'paid',
            source: 'admin',
            amount: kind === 'complimentary' ? 0 : paymentAmount,
            duration_days: days ?? termDays,
            provider: kind === 'complimentary' ? 'complimentary' : 'manual',
            provider_ref: null,
            payment_mode: kind === 'complimentary' ? 'complimentary' : paymentMode,
            payment_reference: String(body.payment?.reference ?? '').trim().slice(0, 100) || null,
            paid_at: new Date(),
            applied_at: new Date(), // the dates were already set above; this order must never extend again
            note: reasonInput(body.reason),
            created_by: actor.id,
        });
        orderId = String(order._id);
        await CardTemplatePayment.create({
            order_id: order._id,
            user_id: userId,
            template_key: key,
            provider: order.provider,
            provider_ref: `${order.provider}_${order.order_no}`,
            amount: order.amount,
            status: 'paid',
            mode: order.payment_mode,
        });
    }

    await logEvent({
        action: kind === 'manual_payment' ? 'manual_payment' : 'grant',
        actor,
        template_key: key,
        user_id: userId,
        subscription_id: result.after._id,
        order_id: orderId,
        reason: reasonInput(body.reason) || (kind === 'complimentary' ? 'Complimentary' : ''),
        before: snapshot(result.before),
        after: snapshot(result.after),
    });
    if (wasRevoked) {
        await logEvent({
            action: 'restore',
            actor,
            template_key: key,
            user_id: userId,
            subscription_id: result.after._id,
            reason: 'Access switched back on by a new grant',
        });
    }
    return getSubscriptionAdmin(String(result.after._id));
};

const loadSub = async (id: string) => {
    const sub = await CardTemplateSubscription.findById(oid(id, 'Subscription'));
    if (!sub) throw new HttpError('Subscription not found.', 404);
    return sub;
};

/** Changes the start and/or expiry of an existing subscription. */
export const setSubscriptionDates = async (actor: Actor, id: string, body: Record<string, unknown>) => {
    const sub = await loadSub(id);
    const startsAt = dateInput(body.starts_at, 'Start date') ?? sub.starts_at;
    const expiresAt = dateInput(body.expires_at, 'Expiry date') ?? sub.expires_at;
    if (body.starts_at === undefined && body.expires_at === undefined) throw new HttpError('Enter a start or expiry date.');
    if (!(expiresAt.getTime() > startsAt.getTime())) throw new HttpError('The expiry must be after the start.');

    const before = snapshot(sub);
    const updated = await CardTemplateSubscription.findOneAndUpdate(
        { _id: sub._id },
        { $set: { starts_at: startsAt, expires_at: expiresAt } },
        { new: true }
    );
    await logEvent({
        action: 'set_dates',
        actor,
        template_key: sub.template_key,
        user_id: sub.user_id,
        subscription_id: sub._id,
        reason: reasonInput(body.reason),
        before,
        after: snapshot(updated),
    });
    return getSubscriptionAdmin(id);
};

/** Adds days. An expired subscription restarts from today; a valid one gets the days added to its expiry. */
export const extendSubscription = async (actor: Actor, id: string, body: Record<string, unknown>) => {
    const sub = await loadSub(id);
    const days = daysInput(body.days);
    if (!days) throw new HttpError('Enter how many days to add.');

    const result = await applyPeriod(String(sub.user_id), sub.template_key, (existing, now) => extendPeriod(existing, days, now), {
        source: 'admin_grant',
    });
    await logEvent({
        action: 'extend',
        actor,
        template_key: sub.template_key,
        user_id: sub.user_id,
        subscription_id: sub._id,
        reason: reasonInput(body.reason),
        before: snapshot(result.before),
        after: snapshot(result.after),
    });
    return getSubscriptionAdmin(id);
};

export const revokeSubscription = async (actor: Actor, id: string, body: Record<string, unknown>) => {
    const sub = await loadSub(id);
    if (sub.revoked_at) throw new HttpError('Access is already revoked.', 409);
    const reason = reasonInput(body.reason);
    const before = snapshot(sub);
    const updated = await CardTemplateSubscription.findOneAndUpdate(
        { _id: sub._id, revoked_at: null },
        { $set: { revoked_at: new Date(), revoked_by: actor.id, revoked_reason: reason } },
        { new: true }
    );
    if (!updated) throw new HttpError('Access is already revoked.', 409);
    await logEvent({ action: 'revoke', actor, template_key: sub.template_key, user_id: sub.user_id, subscription_id: sub._id, reason, before, after: snapshot(updated) });
    return getSubscriptionAdmin(id);
};

export const restoreSubscription = async (actor: Actor, id: string, body: Record<string, unknown>) => {
    const sub = await loadSub(id);
    if (!sub.revoked_at) throw new HttpError('Access is not revoked.', 409);
    const before = snapshot(sub);
    const updated = await CardTemplateSubscription.findOneAndUpdate(
        { _id: sub._id, revoked_at: { $ne: null } },
        { $set: { revoked_at: null, revoked_by: null, revoked_reason: '' } },
        { new: true }
    );
    if (!updated) throw new HttpError('Access is not revoked.', 409);
    await logEvent({ action: 'restore', actor, template_key: sub.template_key, user_id: sub.user_id, subscription_id: sub._id, reason: reasonInput(body.reason), before, after: snapshot(updated) });
    return getSubscriptionAdmin(id);
};

// ─── Orders, payments, audit ─────────────────────────────────────────────────

export const listOrdersAdmin = async (query: Record<string, any>) => {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const filter: Record<string, any> = {};
    if (['pending', 'paid', 'cancelled'].includes(query.status)) filter.status = query.status;
    if (query.template_key) filter.template_key = String(query.template_key);
    if (query.user_id) filter.user_id = oid(query.user_id, 'User');
    if (query.needs_attention === 'true') Object.assign(filter, { status: 'paid', applied_at: null });

    const [rows, total] = await Promise.all([
        CardTemplateOrder.find(filter)
            .populate('user_id', 'name email')
            .sort({ created_at: -1 })
            .skip((page - 1) * limit)
            .limit(limit),
        CardTemplateOrder.countDocuments(filter),
    ]);
    return {
        orders: rows.map((o: any) => ({
            ...orderDto(o),
            user: o.user_id?._id ? { id: String(o.user_id._id), name: o.user_id.name, email: o.user_id.email } : null,
        })),
        total,
        page,
        limit,
        total_pages: Math.ceil(total / limit) || 1,
    };
};

/** Retries activation for an order that was paid but whose subscription was not extended. Safe to repeat. */
export const reapplyOrder = async (actor: Actor, orderId: string) => {
    const order = await CardTemplateOrder.findById(oid(orderId, 'Order'));
    if (!order) throw new HttpError('Order not found.', 404);
    if (order.status !== 'paid') throw new HttpError('Only paid orders can be applied.', 409);
    if (order.applied_at) throw new HttpError('This order has already been applied.', 409);
    const applied = await applyPaidOrder(order, actor);
    if (!applied) throw new HttpError('Could not apply this order. See the error on the order.', 409);
    await logEvent({ action: 'order_reapplied', actor, template_key: order.template_key, user_id: order.user_id, order_id: order._id });
    return orderDto(await CardTemplateOrder.findById(order._id));
};

export const listAuditAdmin = async (query: Record<string, any>) => {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 30));
    const filter: Record<string, any> = {};
    if (query.template_key) filter.template_key = String(query.template_key);
    if (query.user_id) filter.user_id = oid(query.user_id, 'User');
    if (query.actor_kind) filter.actor_kind = String(query.actor_kind);
    const [rows, total] = await Promise.all([
        CardSubscriptionEvent.find(filter).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit),
        CardSubscriptionEvent.countDocuments(filter),
    ]);
    return { events: rows.map(eventDto), total, page, limit, total_pages: Math.ceil(total / limit) || 1 };
};
