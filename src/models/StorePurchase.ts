import mongoose, { Schema, Document } from 'mongoose';

export type StorePurchaseKind = 'initial' | 'renewal' | 'plan_change' | 'addon';

/**
 * One row per thing a store bought: the first plan, each renewal or upgrade, each add-on.
 * Lets admin see exactly what the customer got at the start and what they added later.
 */
export interface IStorePurchase extends Document {
    store_id: mongoose.Types.ObjectId;
    kind: StorePurchaseKind;
    /** Plan name, or add-on name for kind = addon. */
    title: string;
    plan_id?: mongoose.Types.ObjectId | null;
    addon_names: string[];
    amount: number;
    currency: string;
    payment_ref: string;
    source: 'manual' | 'whatsapp' | 'gateway';
    /** Limits the store had right after this purchase (plans) or the increments it added (add-ons). */
    limits: Record<string, number>;
    /** Features this purchase switched on. */
    features: string[];
    /** Term end after this purchase (plans only). */
    expires_at?: Date | null;
    by: string;
    created_at: Date;
}

const StorePurchaseSchema = new Schema<IStorePurchase>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
        kind: { type: String, enum: ['initial', 'renewal', 'plan_change', 'addon'], required: true },
        title: { type: String, required: true },
        plan_id: { type: Schema.Types.ObjectId, ref: 'StorePlan', default: null },
        addon_names: { type: [String], default: [] },
        amount: { type: Number, default: 0 },
        currency: { type: String, default: 'INR' },
        payment_ref: { type: String, default: '' },
        source: { type: String, enum: ['manual', 'whatsapp', 'gateway'], default: 'manual' },
        limits: { type: Schema.Types.Mixed, default: () => ({}) },
        features: { type: [String], default: [] },
        expires_at: { type: Date, default: null },
        by: { type: String, default: '' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

StorePurchaseSchema.index({ store_id: 1, created_at: -1 });

const StorePurchase = mongoose.model<IStorePurchase>('StorePurchase', StorePurchaseSchema, 'store_purchases');
export default StorePurchase;
