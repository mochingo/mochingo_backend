import mongoose, { Schema, Document } from 'mongoose';

export type StoreRequestStatus = 'pending' | 'approved' | 'rejected';

/** A plan purchase request. Saved before WhatsApp opens, so leads are never lost. */
export interface IStoreRequest extends Document {
    /** The consumer who placed the request (signed in with Google). */
    user_id?: mongoose.Types.ObjectId | null;
    business_name: string;
    contact_name: string;
    phone: string;
    email: string;
    plan_id: mongoose.Types.ObjectId;
    plan_name: string;
    addon_ids: mongoose.Types.ObjectId[];
    addon_names: string[];
    total_amount: number;
    currency: string;
    message: string;
    status: StoreRequestStatus;
    store_id?: mongoose.Types.ObjectId | null;
    admin_note: string;
    handled_by?: mongoose.Types.ObjectId | null;
    handled_at?: Date | null;
    created_at: Date;
    updated_at: Date;
}

const StoreRequestSchema = new Schema<IStoreRequest>(
    {
        user_id: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
        business_name: { type: String, required: true, trim: true, maxlength: 100 },
        contact_name: { type: String, default: '', trim: true, maxlength: 100 },
        phone: { type: String, default: '', trim: true, maxlength: 30 },
        email: { type: String, default: '', trim: true, lowercase: true, maxlength: 160 },
        plan_id: { type: Schema.Types.ObjectId, ref: 'StorePlan', required: true },
        plan_name: { type: String, default: '' },
        addon_ids: { type: [Schema.Types.ObjectId], ref: 'StoreAddon', default: [] },
        addon_names: { type: [String], default: [] },
        total_amount: { type: Number, default: 0 },
        currency: { type: String, default: 'INR' },
        message: { type: String, default: '', maxlength: 500 },
        status: { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending', index: true },
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', default: null },
        admin_note: { type: String, default: '' },
        handled_by: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
        handled_at: { type: Date, default: null },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const StoreRequest = mongoose.model<IStoreRequest>('StoreRequest', StoreRequestSchema, 'store_requests');
export default StoreRequest;
