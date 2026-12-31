import mongoose, { Schema, Types } from 'mongoose';
import { timestamps } from './shared.js';

export interface IOmsCategory {
    _id: Types.ObjectId;
    name: string;
    /** Lower-cased name, so "NFC Cards" and "nfc cards" cannot both exist. */
    name_key: string;
    description: string;
    is_active: boolean;
}

const schema = new Schema<IOmsCategory>(
    {
        name: { type: String, required: true, trim: true, maxlength: 80 },
        name_key: { type: String, required: true, unique: true },
        description: { type: String, default: '', trim: true, maxlength: 500 },
        is_active: { type: Boolean, default: true },
    },
    { timestamps }
);

export default mongoose.model<IOmsCategory>('OmsCategory', schema, 'oms_categories');
