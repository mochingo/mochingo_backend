import mongoose, { Schema, Types } from 'mongoose';
import { timestamps } from './shared.js';

export interface IOmsCourier {
    _id: Types.ObjectId;
    name: string;
    name_key: string;
    /** Optional. `{tracking_id}` is replaced by the tracking number. */
    tracking_url_template: string;
    contact: string;
    is_active: boolean;
}

const schema = new Schema<IOmsCourier>(
    {
        name: { type: String, required: true, trim: true, maxlength: 120 },
        name_key: { type: String, required: true, unique: true },
        tracking_url_template: { type: String, default: '', trim: true, maxlength: 1000 },
        contact: { type: String, default: '', trim: true, maxlength: 200 },
        is_active: { type: Boolean, default: true },
    },
    { timestamps }
);

export default mongoose.model<IOmsCourier>('OmsCourier', schema, 'oms_couriers');
