import mongoose, { Schema, Document } from 'mongoose';

export type StoreMediaPurpose = 'product' | 'banner' | 'logo' | 'category';

/**
 * One uploaded image. Catalog documents reference this by id, never by raw URL,
 * so moving from Cloudinary to S3 only means updating these rows.
 */
export interface IStoreMedia extends Document {
    store_id: mongoose.Types.ObjectId;
    purpose: StoreMediaPurpose;
    provider: 'cloudinary' | 's3';
    /** Cloudinary public_id, or S3 key. */
    public_id: string;
    url: string;
    bytes: number;
    width: number;
    height: number;
    format: string;
    uploaded_by: string;
    created_at: Date;
}

const StoreMediaSchema = new Schema<IStoreMedia>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
        purpose: { type: String, enum: ['product', 'banner', 'logo', 'category'], required: true },
        provider: { type: String, enum: ['cloudinary', 's3'], default: 'cloudinary' },
        public_id: { type: String, required: true },
        url: { type: String, required: true },
        bytes: { type: Number, default: 0 },
        width: { type: Number, default: 0 },
        height: { type: Number, default: 0 },
        format: { type: String, default: '' },
        uploaded_by: { type: String, default: '' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

const StoreMedia = mongoose.model<IStoreMedia>('StoreMedia', StoreMediaSchema, 'store_media');
export default StoreMedia;
