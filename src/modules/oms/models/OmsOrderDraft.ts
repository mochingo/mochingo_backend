import mongoose, { Schema, Types } from 'mongoose';
import { timestamps } from './shared.js';

/**
 * An order somebody could not finish yet, for example because the address comes later. It is only a kept form: no order
 * number, no stock, no payment, and in no report. It becomes an order, and disappears here, once everything is filled in.
 */
export interface IOmsOrderDraft {
    _id: Types.ObjectId;
    /** Same id for every try of one form, so a repeated request never keeps it twice. */
    request_id?: string;
    name: string;
    whatsapp: string;
    customer: Types.ObjectId | null;
    variants: Types.ObjectId[];
    /** The order form as it was. Only the form itself reads it; the finished order is checked like any other. */
    form: Record<string, unknown>;
    created_by: Types.ObjectId;
    created_by_name: string;
    created_at: Date;
    updated_at: Date;
}

const schema = new Schema<IOmsOrderDraft>(
    {
        request_id: { type: String },
        name: { type: String, default: '', trim: true, maxlength: 160 },
        whatsapp: { type: String, default: '', trim: true, maxlength: 30, index: true },
        customer: { type: Schema.Types.ObjectId, ref: 'OmsCustomer', default: null },
        variants: { type: [Schema.Types.ObjectId], default: [] },
        form: { type: Schema.Types.Mixed, required: true },
        created_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true, index: true },
        created_by_name: { type: String, required: true },
    },
    { timestamps, minimize: false }
);
schema.index({ request_id: 1 }, { unique: true, partialFilterExpression: { request_id: { $type: 'string' } } });

export default mongoose.model<IOmsOrderDraft>('OmsOrderDraft', schema, 'oms_order_drafts');
