import mongoose, { Schema, Types } from 'mongoose';
import { CUSTOMER_TYPES } from '../constants/order.constants.js';
import { timestamps } from './shared.js';

export interface IAddress {
    country: string;
    state: string;
    city: string;
    address: string;
    postal_code: string;
}

export interface IOmsCustomer extends IAddress {
    _id: Types.ObjectId;
    name: string;
    whatsapp: string;
    email: string;
    /** Where orders go. Null = the same as the address above. */
    shipping_address: IAddress | null;
    type: (typeof CUSTOMER_TYPES)[number];
    /** Both optional. `name` is the person to ask for; the shop's own name goes here. */
    business_name: string;
    business_category: string;
    notes: string;
    created_by: Types.ObjectId;
    created_at: Date;
    updated_at: Date;
}

const addressKeys = {
    country: { type: String, required: true, uppercase: true, minlength: 2, maxlength: 2 },
    /** Empty only for a customer who has always picked up at the office. The service decides, see `checkAddress`. */
    state: { type: String, default: '', trim: true, maxlength: 120 },
    city: { type: String, default: '', trim: true, maxlength: 120 },
    address: { type: String, default: '', trim: true, maxlength: 600 },
    postal_code: { type: String, default: '', trim: true, maxlength: 20 },
};
const schema = new Schema<IOmsCustomer>(
    {
        name: { type: String, required: true, trim: true, maxlength: 160 },
        /** Canonical E.164 (+919876543210). The unique index is what really prevents duplicates. */
        whatsapp: { type: String, required: true, unique: true, match: /^\+[1-9]\d{7,14}$/ },
        email: { type: String, default: '', trim: true, lowercase: true, index: true },
        ...addressKeys,
        country: { ...addressKeys.country, index: true },
        shipping_address: { type: new Schema<IAddress>(addressKeys, { _id: false }), default: null },
        type: { type: String, enum: CUSTOMER_TYPES, default: 'individual' },
        business_name: { type: String, default: '', trim: true, maxlength: 160 },
        business_category: { type: String, default: '', trim: true, maxlength: 120 },
        notes: { type: String, default: '', trim: true, maxlength: 2000 },
        created_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
    },
    { timestamps }
);
schema.index({ created_at: -1 });

export default mongoose.model<IOmsCustomer>('OmsCustomer', schema, 'oms_customers');
