import mongoose, { Schema, Types } from 'mongoose';
import { MOVEMENT_TYPES, type MovementType } from '../constants/order.constants.js';
import { timestamps } from './shared.js';

export interface IOmsInventoryMovement {
    _id: Types.ObjectId;
    /** Unique per real-world stock event. Packing the same order twice produces the same key, so it runs once. */
    idempotency_key: string;
    state: 'pending' | 'applied';
    product: Types.ObjectId;
    variant: Types.ObjectId;
    product_name: string;
    variant_name: string;
    sku: string;
    type: MovementType;
    /** Signed change: negative = stock out. */
    quantity: number;
    previous_stock: number | null;
    new_stock: number | null;
    order: Types.ObjectId | null;
    order_number: string;
    stock_cycle: number | null;
    employee: Types.ObjectId;
    employee_name: string;
    reason: string;
    created_at: Date;
}

const schema = new Schema<IOmsInventoryMovement>(
    {
        idempotency_key: { type: String, required: true, unique: true },
        state: { type: String, enum: ['pending', 'applied'], default: 'pending' },
        product: { type: Schema.Types.ObjectId, ref: 'OmsProduct', required: true, index: true },
        variant: { type: Schema.Types.ObjectId, ref: 'OmsVariant', required: true },
        product_name: { type: String, required: true },
        variant_name: { type: String, default: '' },
        sku: { type: String, required: true },
        type: { type: String, enum: MOVEMENT_TYPES, required: true },
        quantity: { type: Number, required: true },
        previous_stock: { type: Number, default: null },
        new_stock: { type: Number, default: null },
        order: { type: Schema.Types.ObjectId, ref: 'OmsOrder', default: null, index: true },
        order_number: { type: String, default: '' },
        stock_cycle: { type: Number, default: null },
        employee: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
        employee_name: { type: String, required: true },
        reason: { type: String, default: '', trim: true, maxlength: 500 },
    },
    { timestamps }
);
schema.index({ variant: 1, created_at: -1 });
schema.index({ created_at: -1 });

export default mongoose.model<IOmsInventoryMovement>('OmsInventoryMovement', schema, 'oms_inventory_movements');
