import mongoose, { Schema, Types } from 'mongoose';
import { timestamps } from './shared.js';

/** One row per login. Only hashes of the refresh token are stored; the token itself lives in an httpOnly cookie. */
export interface IOmsSession {
    _id: Types.ObjectId;
    user: Types.ObjectId;
    token_hash: string;
    previous_hash: string | null;
    rotated_at: Date;
    expires_at: Date;
    revoked_at: Date | null;
    ip: string;
    user_agent: string;
    created_at: Date;
}

const schema = new Schema<IOmsSession>(
    {
        user: { type: Schema.Types.ObjectId, ref: 'OmsUser', required: true, index: true },
        token_hash: { type: String, required: true, unique: true },
        previous_hash: { type: String, default: null, index: true },
        rotated_at: { type: Date, required: true },
        expires_at: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
        revoked_at: { type: Date, default: null },
        ip: { type: String, default: '' },
        user_agent: { type: String, default: '', maxlength: 400 },
    },
    { timestamps }
);

export default mongoose.model<IOmsSession>('OmsSession', schema, 'oms_sessions');
