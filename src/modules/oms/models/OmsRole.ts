import mongoose, { Schema, Types } from 'mongoose';
import { ROLE_KEYS, type Permission, type RoleKey } from '../constants/permissions.js';
import { timestamps } from './shared.js';

export interface IOmsRole {
    _id: Types.ObjectId;
    key: RoleKey;
    name: string;
    description: string;
    permissions: Permission[];
}

const schema = new Schema<IOmsRole>(
    {
        key: { type: String, enum: ROLE_KEYS, required: true, unique: true },
        name: { type: String, required: true },
        description: { type: String, default: '' },
        permissions: { type: [String], default: [] },
    },
    { timestamps }
);

export default mongoose.model<IOmsRole>('OmsRole', schema, 'oms_roles');
