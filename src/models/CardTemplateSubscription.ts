import mongoose, { Schema, Document } from 'mongoose';

export type CardSubscriptionStatus = 'active' | 'scheduled' | 'expired' | 'revoked';
export type CardSubscriptionSource = 'purchase' | 'manual_payment' | 'complimentary' | 'admin_grant';

/**
 * A customer's access to ONE premium template, for their whole account. There is at most one row per
 * (user, template); renewals extend `expires_at`. Independent of the digital card's own validity.
 *
 * The status is never stored. It is derived from the dates and `revoked_at` every time (see
 * `subscriptionStatus`), so an expiry takes effect at the exact second with no background job.
 */
export interface ICardTemplateSubscription extends Document {
    user_id: mongoose.Types.ObjectId;
    template_key: string;
    starts_at: Date;
    expires_at: Date;
    /** Set while an admin has switched access off. Dates are kept so it can be restored. */
    revoked_at?: Date | null;
    revoked_by?: string | null;
    revoked_reason?: string;
    /** How the most recent period was obtained. */
    source: CardSubscriptionSource;
    created_at: Date;
    updated_at: Date;
}

const CardTemplateSubscriptionSchema = new Schema<ICardTemplateSubscription>(
    {
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        template_key: { type: String, required: true, index: true },
        starts_at: { type: Date, required: true },
        expires_at: { type: Date, required: true, index: true },
        revoked_at: { type: Date, default: null },
        revoked_by: { type: String, default: null },
        revoked_reason: { type: String, default: '', maxlength: 300 },
        source: { type: String, enum: ['purchase', 'manual_payment', 'complimentary', 'admin_grant'], default: 'purchase' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

CardTemplateSubscriptionSchema.index({ user_id: 1, template_key: 1 }, { unique: true });

const CardTemplateSubscription = mongoose.model<ICardTemplateSubscription>(
    'CardTemplateSubscription',
    CardTemplateSubscriptionSchema,
    'card_template_subscriptions'
);
export default CardTemplateSubscription;

/** Status right now (or at `now`). The single place that decides what "active" means. */
export const subscriptionStatus = (
    sub: { starts_at: Date; expires_at: Date; revoked_at?: Date | null },
    now: Date = new Date()
): CardSubscriptionStatus => {
    if (sub.revoked_at) return 'revoked';
    if (now.getTime() < new Date(sub.starts_at).getTime()) return 'scheduled';
    if (now.getTime() >= new Date(sub.expires_at).getTime()) return 'expired';
    return 'active';
};
