/**
 * Template subscriptions: the rules for who may use which premium template, and for how long.
 * Everything that reads or changes a subscription goes through this file so the rules live in one place.
 */
import mongoose from 'mongoose';
import CardTemplate from '../models/CardTemplate.js';
import CardTemplateSubscription, {
    CardSubscriptionSource,
    CardSubscriptionStatus,
    ICardTemplateSubscription,
    subscriptionStatus,
} from '../models/CardTemplateSubscription.js';
import CardSubscriptionEvent, { CardSubscriptionAction } from '../models/CardSubscriptionEvent.js';
import { CARD_TEMPLATES, DEFAULT_TEMPLATE_KEY, getTemplateDefinition } from '../config/card-studio.config.js';
import { HttpError } from '../utils/smart-qr.util.js';

export const DAY_MS = 86_400_000;

export interface Actor {
    kind: 'admin' | 'customer' | 'system';
    id: string;
    name: string;
}

/** An error the frontend can act on (e.g. show a "Renew" button) through `code`. */
export class CardAccessError extends HttpError {
    constructor(message: string, public code: string, status = 403) {
        super(message, status);
    }
}

// ─── Templates catalogue (rows seeded from the registry) ─────────────────────

/** Makes sure every template in the registry has a database row. Never overwrites an admin's price or switch. */
export const ensureTemplatesSeeded = async (): Promise<void> => {
    if ((await CardTemplate.countDocuments({ key: { $in: CARD_TEMPLATES.map((t) => t.key) } })) >= CARD_TEMPLATES.length) return;
    await CardTemplate.bulkWrite(
        CARD_TEMPLATES.map((t) => ({
            updateOne: {
                filter: { key: t.key },
                update: {
                    $setOnInsert: {
                        key: t.key,
                        name: t.name,
                        tier: t.tier,
                        description: t.tagline,
                        price: 0,
                        currency: 'INR',
                        subscription_days: 365,
                        is_enabled: true,
                        sort_order: t.sortOrder,
                    },
                },
                upsert: true,
            },
        }))
    );
};

// ─── Events ──────────────────────────────────────────────────────────────────

export const logEvent = async (e: {
    action: CardSubscriptionAction;
    actor: Actor;
    template_key: string;
    user_id?: string | mongoose.Types.ObjectId | null;
    subscription_id?: string | mongoose.Types.ObjectId | null;
    order_id?: string | mongoose.Types.ObjectId | null;
    reason?: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
}) =>
    CardSubscriptionEvent.create({
        action: e.action,
        actor_kind: e.actor.kind,
        actor_id: e.actor.id,
        actor_name: e.actor.name,
        template_key: e.template_key,
        user_id: e.user_id ?? null,
        subscription_id: e.subscription_id ?? null,
        order_id: e.order_id ?? null,
        reason: (e.reason ?? '').slice(0, 300),
        before: e.before ?? null,
        after: e.after ?? null,
    });

/** The few fields worth keeping in an audit row. */
export const snapshot = (sub: ICardTemplateSubscription | null) =>
    sub
        ? {
              starts_at: sub.starts_at,
              expires_at: sub.expires_at,
              status: subscriptionStatus(sub),
              revoked_at: sub.revoked_at ?? null,
              source: sub.source,
          }
        : null;

// ─── DTOs ────────────────────────────────────────────────────────────────────

export const subscriptionDto = (sub: any, now = new Date()) => {
    const status: CardSubscriptionStatus = subscriptionStatus(sub, now);
    const msLeft = new Date(sub.expires_at).getTime() - now.getTime();
    return {
        id: String(sub._id),
        user_id: String(sub.user_id?._id ?? sub.user_id),
        template_key: sub.template_key as string,
        template_name: getTemplateDefinition(sub.template_key)?.name ?? sub.template_key,
        status,
        starts_at: sub.starts_at as Date,
        expires_at: sub.expires_at as Date,
        days_left: status === 'active' ? Math.max(0, Math.ceil(msLeft / DAY_MS)) : 0,
        revoked_at: (sub.revoked_at ?? null) as Date | null,
        revoked_reason: (sub.revoked_reason ?? '') as string,
        source: sub.source as CardSubscriptionSource,
        created_at: sub.created_at as Date,
        updated_at: sub.updated_at as Date,
    };
};

// ─── Period maths ────────────────────────────────────────────────────────────

export interface Period {
    starts_at: Date;
    expires_at: Date;
}

/**
 * Adds `days` to a subscription.
 *  - no subscription, or an expired one: a fresh term starting now;
 *  - active or not yet started: the days are ADDED to the current expiry, so renewing early loses nothing.
 * Revocation is ignored here on purpose: it is a separate switch.
 */
export const extendPeriod = (
    existing: Pick<ICardTemplateSubscription, 'starts_at' | 'expires_at'> | null,
    days: number,
    now: Date
): Period => {
    const add = days * DAY_MS;
    if (!existing) return { starts_at: now, expires_at: new Date(now.getTime() + add) };
    const live = subscriptionStatus({ starts_at: existing.starts_at, expires_at: existing.expires_at, revoked_at: null }, now) !== 'expired';
    if (!live) return { starts_at: now, expires_at: new Date(now.getTime() + add) };
    return { starts_at: existing.starts_at, expires_at: new Date(new Date(existing.expires_at).getTime() + add) };
};

interface ApplyOptions {
    source: CardSubscriptionSource;
    /** Admin actions switch access back on; a customer's payment never overrides a revocation. */
    clearRevoke?: boolean;
}

/**
 * Creates or changes the one subscription row for (user, template). `plan` receives the current row and returns
 * the new dates. Written as a compare-and-set loop, so two requests that arrive together cannot both extend from
 * the same old expiry (the second sees the first one's result and retries).
 */
export const applyPeriod = async (
    userId: string,
    templateKey: string,
    plan: (existing: ICardTemplateSubscription | null, now: Date) => Period,
    options: ApplyOptions
): Promise<{ before: ICardTemplateSubscription | null; after: ICardTemplateSubscription }> => {
    for (let attempt = 0; attempt < 5; attempt++) {
        const now = new Date();
        const existing = await CardTemplateSubscription.findOne({ user_id: userId, template_key: templateKey });
        const next = plan(existing, now);
        if (!(next.expires_at.getTime() > next.starts_at.getTime())) {
            throw new HttpError('The expiry must be after the start.');
        }

        if (!existing) {
            try {
                const created = await CardTemplateSubscription.create({
                    user_id: userId,
                    template_key: templateKey,
                    starts_at: next.starts_at,
                    expires_at: next.expires_at,
                    source: options.source,
                });
                return { before: null, after: created };
            } catch (error: any) {
                if (error?.code === 11000) continue; // someone created it a moment ago: go round again and extend it
                throw error;
            }
        }

        const set: Record<string, unknown> = { starts_at: next.starts_at, expires_at: next.expires_at, source: options.source };
        if (options.clearRevoke) {
            set.revoked_at = null;
            set.revoked_by = null;
            set.revoked_reason = '';
        }
        const updated = await CardTemplateSubscription.findOneAndUpdate(
            {
                _id: existing._id,
                starts_at: existing.starts_at,
                expires_at: existing.expires_at,
                revoked_at: existing.revoked_at ?? null,
            },
            { $set: set },
            { new: true }
        );
        if (updated) return { before: existing, after: updated };
    }
    throw new HttpError('The subscription was changed at the same time. Please try again.', 409);
};

// ─── Reading ─────────────────────────────────────────────────────────────────

export const getSubscription = (userId: string, templateKey: string) =>
    CardTemplateSubscription.findOne({ user_id: userId, template_key: templateKey });

export const listUserSubscriptions = async (userId: string) => {
    const rows = await CardTemplateSubscription.find({ user_id: userId }).sort({ expires_at: -1 });
    return rows.map((r) => subscriptionDto(r));
};

// ─── Access rules (the part the public card and the editor both depend on) ───

export type UnavailableReason =
    | 'subscription_expired'
    | 'access_revoked'
    | 'subscription_not_started'
    | 'no_subscription'
    | 'template_unavailable';

export type Availability = { available: true } | { available: false; reason: UnavailableReason };

const REASON_BY_STATUS: Record<Exclude<CardSubscriptionStatus, 'active'>, UnavailableReason> = {
    expired: 'subscription_expired',
    revoked: 'access_revoked',
    scheduled: 'subscription_not_started',
};

/** Can this owner's card be shown (or edited) using this template right now? Decided by the server, every time. */
export const resolveTemplateAvailability = async (ownerId: string, templateKey?: string | null): Promise<Availability> => {
    const key = templateKey || DEFAULT_TEMPLATE_KEY;
    const def = getTemplateDefinition(key);
    if (!def) return { available: false, reason: 'template_unavailable' };
    if (def.tier === 'free') return { available: true };

    const sub = await getSubscription(ownerId, key);
    if (!sub) return { available: false, reason: 'no_subscription' };
    const status = subscriptionStatus(sub);
    return status === 'active' ? { available: true } : { available: false, reason: REASON_BY_STATUS[status] };
};

const MESSAGE_BY_REASON: Record<UnavailableReason, { message: string; code: string }> = {
    subscription_expired: {
        message: 'The subscription for this template has expired. Renew it to edit and publish this card.',
        code: 'subscription_expired',
    },
    access_revoked: {
        message: 'Access to this template has been switched off for your account. Please contact Mochingo support.',
        code: 'access_revoked',
    },
    subscription_not_started: { message: 'The subscription for this template has not started yet.', code: 'subscription_not_started' },
    no_subscription: { message: 'This premium template needs a subscription.', code: 'subscription_required' },
    template_unavailable: { message: 'This template is not available.', code: 'template_unavailable' },
};

/** Throws a 403 the frontend can read (`data.code`) unless the owner may use this template now. */
export const assertCanUseTemplate = async (ownerId: string, templateKey?: string | null): Promise<void> => {
    const result = await resolveTemplateAvailability(ownerId, templateKey);
    if (result.available) return;
    const { message, code } = MESSAGE_BY_REASON[result.reason];
    throw new CardAccessError(message, code);
};
