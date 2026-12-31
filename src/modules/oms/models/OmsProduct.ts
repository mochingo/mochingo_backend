import mongoose, { Schema, Types } from 'mongoose';
import { CURRENCY_CODES, PRODUCT_TYPES } from '../constants/order.constants.js';
import { timestamps } from './shared.js';

/** One part of a product that is made while packing: a raw material, or a variant of another product. */
export interface IProductPart { material: Types.ObjectId | null; variant: Types.ObjectId | null; /** Pieces for one product. */ quantity: number }

export interface IOmsProduct {
    _id: Types.ObjectId;
    name: string;
    sku: string;
    category: Types.ObjectId;
    description: string;
    images: Types.ObjectId[];
    default_price: number;
    currency: string;
    product_type: (typeof PRODUCT_TYPES)[number];
    is_active: boolean;
    /** Shown first when an order is taken. One list for the whole team. */
    is_favourite: boolean;
    has_variants: boolean;
    track_stock: boolean;
    /** Not empty = made while packing. The parts are deducted then, and the product has no stock of its own (`track_stock` is false). */
    parts: IProductPart[];
    created_by: Types.ObjectId;
    created_at: Date;
    updated_at: Date;
}

const productSchema = new Schema<IOmsProduct>(
    {
        name: { type: String, required: true, trim: true, maxlength: 160 },
        sku: { type: String, required: true, unique: true, trim: true, uppercase: true, maxlength: 60 },
        category: { type: Schema.Types.ObjectId, ref: 'OmsCategory', required: true, index: true },
        description: { type: String, default: '', trim: true, maxlength: 4000 },
        images: { type: [{ type: Schema.Types.ObjectId, ref: 'OmsFile' }], default: [] },
        default_price: { type: Number, required: true, min: 0 },
        currency: { type: String, enum: CURRENCY_CODES, required: true },
        product_type: { type: String, enum: PRODUCT_TYPES, default: 'physical' },
        is_active: { type: Boolean, default: true, index: true },
        is_favourite: { type: Boolean, default: false },
        has_variants: { type: Boolean, default: false },
        track_stock: { type: Boolean, default: true },
        parts: {
            type: [new Schema<IProductPart>({
                material: { type: Schema.Types.ObjectId, ref: 'OmsMaterial', default: null }, variant: { type: Schema.Types.ObjectId, ref: 'OmsVariant', default: null },
                quantity: { type: Number, required: true, min: 1 },
            }, { _id: false })],
            default: [],
        },
        created_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
    },
    { timestamps }
);

/**
 * Stock always lives on a variant. A product without variants has exactly one hidden variant (`is_default`) that shares
 * its SKU, so packing, alerts and history work the same way for every product.
 */
export interface IOmsVariant {
    _id: Types.ObjectId;
    product: Types.ObjectId;
    sku: string;
    name: string;
    attributes: { name: string; value: string }[];
    /** Null means "use the product's default price". */
    price: number | null;
    stock: number;
    low_stock_threshold: number;
    is_active: boolean;
    is_default: boolean;
    /** The latest stock operations applied to this row. This is what makes each operation run at most once. */
    recent_ops: { key: string; prev: number; next: number }[];
    created_at: Date;
    updated_at: Date;
}

const variantSchema = new Schema<IOmsVariant>(
    {
        product: { type: Schema.Types.ObjectId, ref: 'OmsProduct', required: true, index: true },
        sku: { type: String, required: true, unique: true, trim: true, uppercase: true, maxlength: 60 },
        name: { type: String, default: '', trim: true, maxlength: 160 },
        attributes: {
            type: [new Schema({ name: { type: String, required: true, trim: true }, value: { type: String, required: true, trim: true } }, { _id: false })],
            default: [],
        },
        price: { type: Number, default: null, min: 0 },
        stock: { type: Number, default: 0 },
        low_stock_threshold: { type: Number, default: 0, min: 0 },
        is_active: { type: Boolean, default: true },
        is_default: { type: Boolean, default: false },
        recent_ops: { type: [new Schema({ key: String, prev: Number, next: Number }, { _id: false })], default: [], select: false },
    },
    { timestamps }
);

export const OmsVariant = mongoose.model<IOmsVariant>('OmsVariant', variantSchema, 'oms_product_variants');
export default mongoose.model<IOmsProduct>('OmsProduct', productSchema, 'oms_products');
