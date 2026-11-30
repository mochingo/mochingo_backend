import mongoose, { Schema, Document } from 'mongoose';

export interface IStoreCategory extends Document {
    store_id: mongoose.Types.ObjectId;
    name: string;
    image_media_id?: mongoose.Types.ObjectId | null;
    sort_order: number;
    is_active: boolean;
    edited_by: 'owner' | 'admin';
    created_at: Date;
    updated_at: Date;
}

const StoreCategorySchema = new Schema<IStoreCategory>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
        name: { type: String, required: true, trim: true, maxlength: 60 },
        image_media_id: { type: Schema.Types.ObjectId, ref: 'StoreMedia', default: null },
        sort_order: { type: Number, default: 0 },
        is_active: { type: Boolean, default: true },
        edited_by: { type: String, enum: ['owner', 'admin'], default: 'owner' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const StoreCategory = mongoose.model<IStoreCategory>('StoreCategory', StoreCategorySchema, 'store_categories');
export default StoreCategory;
