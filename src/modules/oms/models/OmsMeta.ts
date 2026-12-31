import mongoose, { Schema, Types } from 'mongoose';
import { CURRENCY_CODES, DELAYED_AFTER_DAYS } from '../constants/order.constants.js';
import { timestamps } from './shared.js';

/** Order numbers. Only ever incremented, so a cancelled order's number is never used again. */
export interface IOmsCounter { _id: string; seq: number }
export const OmsCounter = mongoose.model<IOmsCounter>(
    'OmsCounter',
    new Schema<IOmsCounter>({ _id: { type: String, required: true }, seq: { type: Number, default: 0 } }, { versionKey: false }),
    'oms_counters'
);

export interface IConversionRate {
    from: string;
    to: string;
    rate: number;
    as_of: Date;
    source: string;
}
export interface IOmsSettings {
    _id: string;
    business_name: string;
    timezone: string;
    default_currency: string;
    currencies: string[];
    allow_overpayment: boolean;
    default_low_stock_threshold: number;
    /** An open order counts as delayed when its status has not changed for this many days. 0 switches it off. */
    delayed_after_days: number;
    /** The "From" part of an address label. The name is the business name. */
    sender_address: string;
    sender_phone: string;
    /** Used only when somebody explicitly asks a report to convert. */
    conversion_rates: IConversionRate[];
}
const settingsSchema = new Schema<IOmsSettings>(
    {
        _id: { type: String, default: 'main' },
        business_name: { type: String, default: 'Mochingo' },
        timezone: { type: String, default: 'Asia/Kolkata' },
        default_currency: { type: String, enum: CURRENCY_CODES, default: 'INR' },
        currencies: { type: [{ type: String, enum: CURRENCY_CODES }], default: ['INR', 'AED', 'USD'] },
        allow_overpayment: { type: Boolean, default: false },
        default_low_stock_threshold: { type: Number, default: 5, min: 0 },
        delayed_after_days: { type: Number, default: DELAYED_AFTER_DAYS, min: 0 },
        sender_address: { type: String, default: '', trim: true, maxlength: 300 },
        sender_phone: { type: String, default: '', trim: true, maxlength: 40 },
        conversion_rates: {
            type: [
                new Schema(
                    {
                        from: { type: String, enum: CURRENCY_CODES, required: true },
                        to: { type: String, enum: CURRENCY_CODES, required: true },
                        rate: { type: Number, required: true, min: 0 },
                        as_of: { type: Date, required: true },
                        source: { type: String, required: true, trim: true, maxlength: 200 },
                    },
                    { _id: false }
                ),
            ],
            default: [],
        },
    },
    { timestamps }
);
export const OmsSettings = mongoose.model<IOmsSettings>('OmsSettings', settingsSchema, 'oms_settings');

export interface IOmsFile {
    _id: Types.ObjectId;
    provider: string;
    storage_key: string;
    original_name: string;
    mime: string;
    bytes: number;
    purpose: 'order' | 'product';
    /** Null until the order or product that uses it is saved. */
    order: Types.ObjectId | null;
    order_item: Types.ObjectId | null;
    product: Types.ObjectId | null;
    /** Set while an unfinished order holds it, so it is not cleaned up. */
    draft?: Types.ObjectId | null;
    uploaded_by: Types.ObjectId;
    created_at: Date;
}
export const OmsFile = mongoose.model<IOmsFile>(
    'OmsFile',
    new Schema<IOmsFile>(
        {
            provider: { type: String, required: true },
            storage_key: { type: String, required: true, select: false },
            original_name: { type: String, required: true, maxlength: 200 },
            mime: { type: String, required: true },
            bytes: { type: Number, required: true },
            purpose: { type: String, enum: ['order', 'product'], required: true },
            order: { type: Schema.Types.ObjectId, ref: 'OmsOrder', default: null, index: true },
            order_item: { type: Schema.Types.ObjectId, default: null },
            product: { type: Schema.Types.ObjectId, ref: 'OmsProduct', default: null },
            draft: { type: Schema.Types.ObjectId, ref: 'OmsOrderDraft', default: null, index: true },
            uploaded_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true },
        },
        { timestamps }
    ),
    'oms_files'
);
