import mongoose, { Schema, Document } from 'mongoose';

/** An owner-defined filter, e.g. "Size" with options S/M/L. */
export interface IStoreFilterDef extends Document {
    store_id: mongoose.Types.ObjectId;
    /** Limit this filter to one category (null = applies to every category). */
    category_id?: mongoose.Types.ObjectId | null;
    name: string;
    /** options = pick from a list; range = a number on each product, grouped into buckets (e.g. 100-200). */
    type: 'options' | 'range';
    unit: string;
    options: string[];
    buckets: { label: string; min: number; max: number | null }[];
    sort_order: number;
    is_active: boolean;
    edited_by: 'owner' | 'admin';
    created_at: Date;
    updated_at: Date;
}

const StoreFilterDefSchema = new Schema<IStoreFilterDef>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
        category_id: { type: Schema.Types.ObjectId, ref: 'StoreCategory', default: null },
        name: { type: String, required: true, trim: true, maxlength: 40 },
        type: { type: String, enum: ['options', 'range'], default: 'options' },
        unit: { type: String, default: '', trim: true, maxlength: 12 },
        options: { type: [String], default: [] },
        buckets: { type: Schema.Types.Mixed, default: () => [] },
        sort_order: { type: Number, default: 0 },
        is_active: { type: Boolean, default: true },
        edited_by: { type: String, enum: ['owner', 'admin'], default: 'owner' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const StoreFilterDef = mongoose.model<IStoreFilterDef>('StoreFilterDef', StoreFilterDefSchema, 'store_filter_defs');
export default StoreFilterDef;
