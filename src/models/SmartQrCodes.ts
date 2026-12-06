/** Licences, Smart QR codes, scan timestamps and the admin audit log. */
import mongoose, { Schema } from 'mongoose';
import { SMART_LEVELS } from '../config/smart-qr.config.js';
import { SlotsSchema } from './SmartQrCommerce.js';

const timestamps = { createdAt: 'created_at', updatedAt: 'updated_at' };

/** One per purchase: every QR created from it shares the same expiry. */
const LicenceSchema = new Schema(
    {
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        order_id: { type: Schema.Types.ObjectId, ref: 'SmartOrder', required: true },
        slots: { type: SlotsSchema, required: true },
        used: { type: SlotsSchema, default: () => ({}) },
        term: { type: Schema.Types.Mixed, required: true },
        starts_at: { type: Date, required: true },
        expires_at: { type: Date, required: true, index: true },
        /** List price before offers and coupons: what renewing the same term costs. */
        renewal_price: { type: Number, required: true, min: 0 },
        status: { type: String, enum: ['active', 'cancelled', 'deleted'], default: 'active' },
    },
    { timestamps, minimize: false }
);

export const SmartLicence = mongoose.model('SmartLicence', LicenceSchema, 'smart_licences');

const SmartCodeSchema = new Schema(
    {
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        licence_id: { type: Schema.Types.ObjectId, ref: 'SmartLicence', required: true, index: true },
        token: { type: String, required: true, unique: true, lowercase: true },
        label: { type: String, required: true, trim: true, maxlength: 80 },
        /** Empty until the owner sets it (codes made in bulk start empty); scanning an empty one shows "not set up yet". */
        destination_url: { type: String, default: '', maxlength: 2000 },
        level: { type: String, enum: SMART_LEVELS, required: true },
        design: { type: Schema.Types.Mixed, default: null },
        logo_data_url: { type: String, default: null },
        scan_count: { type: Number, default: 0 },
        last_scanned_at: { type: Date, default: null },
    },
    { timestamps, minimize: false }
);

export const SmartCode = mongoose.model('SmartCode', SmartCodeSchema, 'smart_qrs');

/** Written only for analytics-level codes. Deliberately holds no IP, device or location. */
const ScanSchema = new Schema(
    {
        qr_id: { type: Schema.Types.ObjectId, ref: 'SmartCode', required: true },
        at: { type: Date, required: true, default: Date.now },
    },
    { versionKey: false }
);
ScanSchema.index({ qr_id: 1, at: -1 });

export const SmartScan = mongoose.model('SmartScan', ScanSchema, 'smart_qr_scans');

const AuditSchema = new Schema(
    {
        admin_id: { type: Schema.Types.ObjectId, ref: 'Admin', required: true },
        admin_name: { type: String, default: 'Admin' },
        action: { type: String, required: true },
        summary: { type: String, required: true },
        detail: { type: Schema.Types.Mixed, default: null },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: false } }
);
AuditSchema.index({ created_at: -1 });

export const SmartAudit = mongoose.model('SmartAudit', AuditSchema, 'smart_audit_logs');
