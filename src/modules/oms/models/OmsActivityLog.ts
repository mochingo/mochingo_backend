import mongoose, { Schema, Types } from 'mongoose';

export interface IOmsActivityLog {
    _id: Types.ObjectId;
    employee: Types.ObjectId | null;
    employee_name: string;
    action: string;
    entity_type: string;
    entity_id: string;
    /** Human-readable name of the entity (MCH-0001, a customer's name…). */
    entity_label: string;
    changes: Record<string, unknown>;
    ip: string;
    at: Date;
}

const schema = new Schema<IOmsActivityLog>(
    {
        employee: { type: Schema.Types.ObjectId, ref: 'OmsUser', default: null },
        employee_name: { type: String, default: '' },
        action: { type: String, required: true, index: true },
        entity_type: { type: String, required: true },
        entity_id: { type: String, required: true },
        entity_label: { type: String, default: '' },
        changes: { type: Schema.Types.Mixed, default: {} },
        ip: { type: String, default: '' },
        at: { type: Date, default: () => new Date(), immutable: true },
    },
    { versionKey: false, minimize: false }
);
schema.index({ at: -1 });
schema.index({ employee: 1, at: -1 });
schema.index({ entity_type: 1, entity_id: 1, at: -1 });

// Append-only: there is no API to change a log, and the model itself refuses to.
const refuse = () => {
    throw new Error('Activity logs cannot be changed');
};
schema.pre(['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndReplace', 'replaceOne', 'deleteOne', 'deleteMany', 'findOneAndDelete'], refuse);
schema.pre('save', function () {
    if (!this.isNew) refuse();
});

export default mongoose.model<IOmsActivityLog>('OmsActivityLog', schema, 'oms_activity_logs');
