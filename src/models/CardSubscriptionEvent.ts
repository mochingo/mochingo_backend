import mongoose, { Schema, Document } from 'mongoose';

export type CardSubscriptionAction =
    | 'purchase'
    | 'renewal'
    | 'grant'
    | 'extend'
    | 'set_dates'
    | 'revoke'
    | 'restore'
    | 'price_change'
    | 'template_enabled'
    | 'template_disabled'
    | 'manual_payment'
    | 'order_reapplied';

/**
 * Append-only history. Doubles as the audit trail for every manual admin action (who, what, before/after)
 * and as the subscription timeline the customer's purchases appear in. Rows are never edited or deleted.
 */
export interface ICardSubscriptionEvent extends Document {
    user_id?: mongoose.Types.ObjectId | null;
    template_key: string;
    subscription_id?: mongoose.Types.ObjectId | null;
    order_id?: mongoose.Types.ObjectId | null;
    action: CardSubscriptionAction;
    actor_kind: 'admin' | 'customer' | 'system';
    actor_id: string;
    actor_name: string;
    reason: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    created_at: Date;
}

const CardSubscriptionEventSchema = new Schema<ICardSubscriptionEvent>(
    {
        user_id: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
        template_key: { type: String, required: true, index: true },
        subscription_id: { type: Schema.Types.ObjectId, ref: 'CardTemplateSubscription', default: null, index: true },
        order_id: { type: Schema.Types.ObjectId, ref: 'CardTemplateOrder', default: null },
        action: { type: String, required: true },
        actor_kind: { type: String, enum: ['admin', 'customer', 'system'], required: true },
        actor_id: { type: String, default: '' },
        actor_name: { type: String, default: '' },
        reason: { type: String, default: '', maxlength: 300 },
        before: { type: Schema.Types.Mixed, default: null },
        after: { type: Schema.Types.Mixed, default: null },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

CardSubscriptionEventSchema.index({ created_at: -1 });
/**
 * A paid order can extend a subscription at most once, enforced by the database and not only by code:
 * a second attempt to record "this order was applied" fails with a duplicate-key error.
 */
CardSubscriptionEventSchema.index(
    { order_id: 1 },
    { unique: true, partialFilterExpression: { order_id: { $type: 'objectId' }, action: { $in: ['purchase', 'renewal'] } } }
);

const CardSubscriptionEvent = mongoose.model<ICardSubscriptionEvent>(
    'CardSubscriptionEvent',
    CardSubscriptionEventSchema,
    'card_subscription_events'
);
export default CardSubscriptionEvent;
