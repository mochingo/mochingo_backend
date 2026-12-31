import mongoose, { Schema, Types } from 'mongoose';
import { ROLE_KEYS, type Permission, type RoleKey } from '../constants/permissions.js';
import { timestamps } from './shared.js';

export interface IOmsUser {
    _id: Types.ObjectId;
    name: string;
    email: string;
    phone: string;
    password_hash: string;
    role: RoleKey;
    /** Personal exceptions on top of the role. */
    granted_permissions: Permission[];
    revoked_permissions: Permission[];
    is_active: boolean;
    must_change_password: boolean;
    last_login_at: Date | null;
    created_by: Types.ObjectId | null;
    created_at: Date;
    updated_at: Date;
}

const schema = new Schema<IOmsUser>(
    {
        name: { type: String, required: true, trim: true, maxlength: 120 },
        email: { type: String, required: true, unique: true, trim: true, lowercase: true },
        phone: { type: String, default: '', trim: true, maxlength: 30 },
        password_hash: { type: String, required: true, select: false },
        role: { type: String, enum: ROLE_KEYS, required: true, index: true },
        granted_permissions: { type: [String], default: [] },
        revoked_permissions: { type: [String], default: [] },
        is_active: { type: Boolean, default: true },
        must_change_password: { type: Boolean, default: false },
        last_login_at: { type: Date, default: null },
        created_by: { type: Schema.Types.ObjectId, ref: 'OmsUser', default: null },
    },
    { timestamps }
);

export default mongoose.model<IOmsUser>('OmsUser', schema, 'oms_users');
