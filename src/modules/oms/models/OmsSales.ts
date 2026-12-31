import mongoose, { Schema, Types } from 'mongoose';
import { timestamps } from './shared.js';

/** Where an order came from, for example "Meta ads". The admin keeps the list. */
export interface IOmsOrderSource { _id: Types.ObjectId; name: string; name_key: string; is_active: boolean }
/** Who gets the incentive for an order. Not a login: a sales person does not have to be an employee in the system. */
export interface IOmsSalesPerson extends IOmsOrderSource {
    /** Percent of the final product amount, for new orders. Every order keeps the percentage it was made with. */
    incentive_percent: number;
}

const common = {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    name_key: { type: String, required: true, unique: true },
    is_active: { type: Boolean, default: true },
};
export const OmsSalesPerson = mongoose.model<IOmsSalesPerson>(
    'OmsSalesPerson', new Schema<IOmsSalesPerson>({ ...common, incentive_percent: { type: Number, required: true, min: 0, max: 100 } }, { timestamps }), 'oms_sales_persons'
);
export const OmsOrderSource = mongoose.model<IOmsOrderSource>('OmsOrderSource', new Schema<IOmsOrderSource>(common, { timestamps }), 'oms_order_sources');
