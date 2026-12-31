import mongoose, { Schema, Types } from 'mongoose';
import { timestamps } from './shared.js';

/** A full copy of a deleted order and its payments. Nothing reads it, so the order counts nowhere. Kept in case it is needed again. */
export interface IOmsDeletedOrder {
    /** The id the order had. */
    _id: Types.ObjectId;
    order_number: string;
    order: Record<string, unknown>;
    payments: Record<string, unknown>[];
    reason: string;
    requested_by_name: string;
    deleted_by: Types.ObjectId;
    deleted_by_name: string;
    deleted_at: Date;
}

const schema = new Schema<IOmsDeletedOrder>(
    {
        _id: { type: Schema.Types.ObjectId, required: true },
        order_number: { type: String, required: true, index: true },
        order: { type: Schema.Types.Mixed, required: true },
        payments: { type: [Schema.Types.Mixed], default: [] } as any,
        reason: { type: String, default: '' },
        requested_by_name: { type: String, default: '' },
        deleted_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
        deleted_by_name: { type: String, required: true },
        deleted_at: { type: Date, required: true },
    },
    { timestamps, minimize: false }
);

export default mongoose.model<IOmsDeletedOrder>('OmsDeletedOrder', schema, 'oms_deleted_orders');
