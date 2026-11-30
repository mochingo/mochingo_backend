import mongoose, { Schema, Document } from 'mongoose';

export type BannerLinkType = 'none' | 'product' | 'category' | 'url' | 'whatsapp';

/** A poster. Image only; tapping it can go somewhere. One banner can be pinned as the popup. */
export interface IStoreBanner extends Document {
    store_id: mongoose.Types.ObjectId;
    image_media_id: mongoose.Types.ObjectId;
    link_type: BannerLinkType;
    /** product/category id, URL, or WhatsApp message text depending on link_type. */
    link_target: string;
    starts_at?: Date | null;
    ends_at?: Date | null;
    sort_order: number;
    is_active: boolean;
    /** Pinned popup. Only one banner per store can have this set. */
    is_popup: boolean;
    popup_starts_at?: Date | null;
    popup_ends_at?: Date | null;
    /** Seconds the popup stays before closing itself. 0 = stays until closed. */
    popup_seconds: number;
    edited_by: 'owner' | 'admin';
    created_at: Date;
    updated_at: Date;
}

const StoreBannerSchema = new Schema<IStoreBanner>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
        image_media_id: { type: Schema.Types.ObjectId, ref: 'StoreMedia', required: true },
        link_type: { type: String, enum: ['none', 'product', 'category', 'url', 'whatsapp'], default: 'none' },
        link_target: { type: String, default: '', trim: true, maxlength: 500 },
        starts_at: { type: Date, default: null },
        ends_at: { type: Date, default: null },
        sort_order: { type: Number, default: 0 },
        is_active: { type: Boolean, default: true },
        is_popup: { type: Boolean, default: false },
        popup_starts_at: { type: Date, default: null },
        popup_ends_at: { type: Date, default: null },
        popup_seconds: { type: Number, default: 0, min: 0, max: 60 },
        edited_by: { type: String, enum: ['owner', 'admin'], default: 'owner' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const StoreBanner = mongoose.model<IStoreBanner>('StoreBanner', StoreBannerSchema, 'store_banners');
export default StoreBanner;
