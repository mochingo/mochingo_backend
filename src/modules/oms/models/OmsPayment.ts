import mongoose, { Schema, Types } from 'mongoose';
import { CURRENCY_CODES, PAYMENT_METHODS, type PaymentMethod } from '../constants/order.constants.js';
import { timestamps } from './shared.js';

/** Never edited, and only deleted together with its order (see `order-delete.service.ts`). A mistake is reversed (and optionally replaced by a new linked entry). */
export interface IOmsPayment {
    _id: Types.ObjectId;
    order: Types.ObjectId;
    order_number: string;
    customer: Types.ObjectId;
    customer_name: string;
    amount: number;
    currency: string;
    method: PaymentMethod;
    paid_at: Date;
    reference: string;
    notes: string;
    status: 'successful' | 'reversed';
    received_by: Types.ObjectId;
    received_by_name: string;
    recorded_by: Types.ObjectId;
    request_id?: string;
    /** Set on a correction: the payment it replaces. */
    corrects: Types.ObjectId | null;
    reversed_at: Date | null;
    reversed_by: Types.ObjectId | null;
    reversed_by_name: string;
    reversal_reason: string;
    created_at: Date;
}

const schema = new Schema<IOmsPayment>(
    {
        order: { type: Schema.Types.ObjectId, ref: 'OmsOrder', required: true, index: true },
        order_number: { type: String, required: true },
        customer: { type: Schema.Types.ObjectId, ref: 'OmsCustomer', required: true },
        customer_name: { type: String, required: true },
        amount: { type: Number, required: true, min: 0.001 },
        currency: { type: String, enum: CURRENCY_CODES, required: true },
        method: { type: String, enum: PAYMENT_METHODS, required: true },
        paid_at: { type: Date, required: true },
        reference: { type: String, default: '', trim: true, maxlength: 160 },
        notes: { type: String, default: '', trim: true, maxlength: 1000 },
        status: { type: String, enum: ['successful', 'reversed'], default: 'successful' },
        received_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
        received_by_name: { type: String, required: true },
        recorded_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
        request_id: { type: String },
        corrects: { type: Schema.Types.ObjectId, ref: 'OmsPayment', default: null },
        reversed_at: { type: Date, default: null },
        reversed_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', default: null },
        reversed_by_name: { type: String, default: '' },
        reversal_reason: { type: String, default: '', trim: true, maxlength: 500 },
    },
    { timestamps }
);
schema.index({ request_id: 1 }, { unique: true, partialFilterExpression: { request_id: { $type: 'string' } } });
schema.index({ paid_at: -1 });

export default mongoose.model<IOmsPayment>('OmsPayment', schema, 'oms_payments');
