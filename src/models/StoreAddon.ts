import mongoose, { Schema, Document } from 'mongoose';
import { StoreFeatureKey, StoreLimitKey } from '../config/store.config.js';

/** Purchasable extra: raises limits and/or switches features on. */
export interface IStoreAddon extends Document {
    name: string;
    description: string;
    price: number;
    currency: string;
    /** Limit increments, e.g. { max_products: 20 }. */
    limit_increments: Partial<Record<StoreLimitKey, number>>;
    /** Features switched on by this add-on, e.g. ['popup_banner']. */
    enables_features: StoreFeatureKey[];
    is_active: boolean;
    sort_order: number;
    created_at: Date;
    updated_at: Date;
}

const StoreAddonSchema = new Schema<IStoreAddon>(
    {
        name: { type: String, required: true, trim: true, maxlength: 80 },
        description: { type: String, default: '', trim: true, maxlength: 400 },
        price: { type: Number, required: true, min: 0 },
        currency: { type: String, default: 'INR', uppercase: true, trim: true },
        limit_increments: { type: Schema.Types.Mixed, default: () => ({}) },
        enables_features: { type: [String], default: [] },
        is_active: { type: Boolean, default: true, index: true },
        sort_order: { type: Number, default: 0 },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const StoreAddon = mongoose.model<IStoreAddon>('StoreAddon', StoreAddonSchema, 'store_addons');
export default StoreAddon;
