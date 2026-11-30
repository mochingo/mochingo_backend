import mongoose, { Schema, Document } from 'mongoose';

export interface IProductVariant {
    /** Stable key built from the chosen options, e.g. "Size:M|Color:Red". */
    key: string;
    options: Record<string, string>;
    /** Overrides the product price when set. */
    price: number | null;
    offer_price: number | null;
    in_stock: boolean;
}

export interface IStoreProduct extends Document {
    store_id: mongoose.Types.ObjectId;
    category_id?: mongoose.Types.ObjectId | null;
    brand_id?: mongoose.Types.ObjectId | null;
    name: string;
    description: string;
    /** Ordered StoreMedia ids. First is the cover. */
    image_ids: mongoose.Types.ObjectId[];
    price: number;
    offer_price?: number | null;
    in_stock: boolean;
    /** Variant axes, e.g. ["Size", "Color"]. Empty = simple product. */
    option_names: string[];
    variants: IProductVariant[];
    /** Lowest price a customer can pay (base or any variant, offer applied). Used for price filters and sorting. */
    min_price?: number | null;
    /** How many customers tapped Enquire on this product. Drives the Popular sort and badge. */
    enquiry_count: number;
    /** Values for the store's filter definitions, keyed by filter id. */
    attributes: Record<string, string[]>;
    sort_order: number;
    is_active: boolean;
    edited_by: 'owner' | 'admin';
    created_at: Date;
    updated_at: Date;
}

const StoreProductSchema = new Schema<IStoreProduct>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
        category_id: { type: Schema.Types.ObjectId, ref: 'StoreCategory', default: null },
        brand_id: { type: Schema.Types.ObjectId, ref: 'StoreBrand', default: null },
        name: { type: String, required: true, trim: true, maxlength: 120 },
        description: { type: String, default: '', trim: true, maxlength: 1500 },
        image_ids: { type: [Schema.Types.ObjectId], ref: 'StoreMedia', default: [] },
        price: { type: Number, required: true, min: 0 },
        offer_price: { type: Number, default: null, min: 0 },
        in_stock: { type: Boolean, default: true },
        option_names: { type: [String], default: [] },
        variants: { type: Schema.Types.Mixed, default: () => [] },
        min_price: { type: Number, default: null },
        enquiry_count: { type: Number, default: 0, min: 0 },
        attributes: { type: Schema.Types.Mixed, default: () => ({}) },
        sort_order: { type: Number, default: 0 },
        is_active: { type: Boolean, default: true },
        edited_by: { type: String, enum: ['owner', 'admin'], default: 'owner' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

StoreProductSchema.index({ store_id: 1, is_active: 1, category_id: 1, brand_id: 1, price: 1 });
StoreProductSchema.index({ store_id: 1, name: 'text' });

const StoreProduct = mongoose.model<IStoreProduct>('StoreProduct', StoreProductSchema, 'store_products');
export default StoreProduct;
