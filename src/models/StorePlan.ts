import mongoose, { Schema, Document } from 'mongoose';
import { EMPTY_FEATURES, EMPTY_LIMITS, StoreFeatures, StoreLimits } from '../config/store.config.js';

/** A sellable slab or preset bundle. Assigning one copies its limits/features into the store (snapshot). */
export interface IStorePlan extends Document {
    name: string;
    description: string;
    /** Price in the currency below (INR only for now; per-region pricing comes later). */
    price: number;
    currency: string;
    duration_days: number;
    limits: StoreLimits;
    features: StoreFeatures;
    is_bundle: boolean;
    is_active: boolean;
    sort_order: number;
    created_at: Date;
    updated_at: Date;
}

const StorePlanSchema = new Schema<IStorePlan>(
    {
        name: { type: String, required: true, trim: true, maxlength: 80 },
        description: { type: String, default: '', trim: true, maxlength: 400 },
        price: { type: Number, required: true, min: 0 },
        currency: { type: String, default: 'INR', uppercase: true, trim: true },
        duration_days: { type: Number, required: true, min: 1, default: 365 },
        limits: { type: Schema.Types.Mixed, default: () => ({ ...EMPTY_LIMITS }) },
        features: { type: Schema.Types.Mixed, default: () => ({ ...EMPTY_FEATURES }) },
        is_bundle: { type: Boolean, default: false },
        is_active: { type: Boolean, default: true, index: true },
        sort_order: { type: Number, default: 0 },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const StorePlan = mongoose.model<IStorePlan>('StorePlan', StorePlanSchema, 'store_plans');
export default StorePlan;
