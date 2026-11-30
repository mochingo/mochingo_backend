import mongoose, { Schema, Document } from 'mongoose';

/** Admin-visible history of changes to a store (who, what, before/after). */
export interface IStoreAuditLog extends Document {
    store_id: mongoose.Types.ObjectId;
    actor_kind: 'owner' | 'admin' | 'system';
    actor_id: string;
    actor_name: string;
    action: string;
    detail: Record<string, unknown>;
    created_at: Date;
}

const StoreAuditLogSchema = new Schema<IStoreAuditLog>(
    {
        store_id: { type: Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
        actor_kind: { type: String, enum: ['owner', 'admin', 'system'], required: true },
        actor_id: { type: String, default: '' },
        actor_name: { type: String, default: '' },
        action: { type: String, required: true },
        detail: { type: Schema.Types.Mixed, default: () => ({}) },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

StoreAuditLogSchema.index({ store_id: 1, created_at: -1 });

const StoreAuditLog = mongoose.model<IStoreAuditLog>('StoreAuditLog', StoreAuditLogSchema, 'store_audit_logs');
export default StoreAuditLog;
