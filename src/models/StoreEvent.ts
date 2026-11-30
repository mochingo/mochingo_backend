import mongoose, { Schema, Document } from 'mongoose';

export type StoreEventType = 'view' | 'enquiry' | 'banner_click';

/** Anonymous analytics event. No customer data is stored. */
export interface IStoreEvent extends Document {
    store_id: mongoose.Types.ObjectId;
    type: StoreEventType;
    product_id?: mongoose.Types.ObjectId | null;
    banner_id?: mongoose.Types.ObjectId | null;
    created_at: Date;
}

const StoreEventSchema = new Schema<IStoreEvent>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true },
        type: { type: String, enum: ['view', 'enquiry', 'banner_click'], required: true },
        product_id: { type: Schema.Types.ObjectId, default: null },
        banner_id: { type: Schema.Types.ObjectId, default: null },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

StoreEventSchema.index({ store_id: 1, type: 1, created_at: -1 });

const StoreEvent = mongoose.model<IStoreEvent>('StoreEvent', StoreEventSchema, 'store_events');
export default StoreEvent;
