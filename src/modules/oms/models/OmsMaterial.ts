import mongoose, { Schema, Types } from 'mongoose';
import { CURRENCY_CODES, MATERIAL_MOVEMENT_TYPES, type MaterialMovementType } from '../constants/order.constants.js';
import { timestamps } from './shared.js';

/** Something bought to make products with, such as NFC tags. Never sold, so it is kept apart from the products. */
export interface IOmsMaterial {
    _id: Types.ObjectId;
    name: string;
    name_key: string;
    /** What one is called: pieces, sheets, ml. Always counted in whole numbers. */
    unit: string;
    stock: number;
    low_stock_threshold: number;
    is_active: boolean;
    /** See IOmsVariant.recent_ops. */
    recent_ops: { key: string; prev: number; next: number }[];
}
const materialSchema = new Schema<IOmsMaterial>(
    {
        name: { type: String, required: true, trim: true, maxlength: 120 },
        name_key: { type: String, required: true, unique: true },
        unit: { type: String, default: 'pieces', trim: true, maxlength: 20 },
        stock: { type: Number, default: 0 },
        low_stock_threshold: { type: Number, default: 0, min: 0 },
        is_active: { type: Boolean, default: true },
        recent_ops: { type: [new Schema({ key: String, prev: Number, next: Number }, { _id: false })], default: [], select: false },
    },
    { timestamps }
);

export interface IOmsMaterialMovement {
    _id: Types.ObjectId;
    idempotency_key: string;
    state: 'pending' | 'applied';
    material: Types.ObjectId;
    material_name: string;
    unit: string;
    type: MaterialMovementType;
    /** Signed change: negative = used. */
    quantity: number;
    previous_stock: number | null;
    new_stock: number | null;
    /** Purchases: from whom, and what was paid for all of it. */
    supplier: string;
    cost: number | null;
    currency: string;
    /** Set when it was a part of something that was ordered. */
    order: Types.ObjectId | null;
    order_number: string;
    stock_cycle: number | null;
    /** Used for finished stock or an order: which product, and how many were made. */
    product: Types.ObjectId | null;
    product_name: string;
    product_quantity: number | null;
    employee: Types.ObjectId;
    employee_name: string;
    reason: string;
    created_at: Date;
}
const movementSchema = new Schema<IOmsMaterialMovement>(
    {
        idempotency_key: { type: String, required: true, unique: true },
        state: { type: String, enum: ['pending', 'applied'], default: 'pending' },
        material: { type: Schema.Types.ObjectId, ref: 'OmsMaterial', required: true },
        material_name: { type: String, required: true },
        unit: { type: String, default: '' },
        type: { type: String, enum: MATERIAL_MOVEMENT_TYPES, required: true },
        quantity: { type: Number, required: true },
        previous_stock: { type: Number, default: null },
        new_stock: { type: Number, default: null },
        supplier: { type: String, default: '', trim: true, maxlength: 160 },
        cost: { type: Number, default: null, min: 0 },
        currency: { type: String, enum: CURRENCY_CODES, required: true },
        order: { type: Schema.Types.ObjectId, ref: 'OmsOrder', default: null },
        order_number: { type: String, default: '' },
        stock_cycle: { type: Number, default: null },
        product: { type: Schema.Types.ObjectId, ref: 'OmsProduct', default: null },
        product_name: { type: String, default: '' },
        product_quantity: { type: Number, default: null },
        employee: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
        employee_name: { type: String, required: true },
        reason: { type: String, default: '', trim: true, maxlength: 500 },
    },
    { timestamps }
);
movementSchema.index({ material: 1, created_at: -1 });
movementSchema.index({ created_at: -1 });
movementSchema.index({ order: 1 }, { partialFilterExpression: { order: { $type: 'objectId' } } });

export const OmsMaterialMovement = mongoose.model<IOmsMaterialMovement>('OmsMaterialMovement', movementSchema, 'oms_material_movements');
export default mongoose.model<IOmsMaterial>('OmsMaterial', materialSchema, 'oms_materials');
