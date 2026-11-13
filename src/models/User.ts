import mongoose, { Schema, Document } from 'mongoose';

export interface IUser extends Document {
    name: string;
    email: string;
    google_id: string;
    mobile_number?: string;
    place?: string;
    business?: string;
    profile_picture?: string;
    /** Where the account was first created from, e.g. 'free_qr' (public QR generator) or 'website'. */
    signup_source?: string;
    /** Every login "source" this user has signed in through, e.g. ['free_qr']. */
    login_sources: string[];
    /** Denormalised counters for the free QR generator. */
    free_qr_generation_count: number;
    free_qr_last_generated_at?: Date | null;
    created_at: Date;
    updated_at: Date;
}

const UserSchema = new Schema<IUser>(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        email: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            unique: true,
        },
        google_id: {
            type: String,
            required: true,
            unique: true,
        },
        mobile_number: {
            type: String,
            trim: true,
        },
        place: {
            type: String,
            trim: true,
        },
        business: {
            type: String,
            trim: true,
        },
        profile_picture: {
            type: String,
            trim: true,
        },
        signup_source: {
            type: String,
            trim: true,
        },
        login_sources: {
            type: [String],
            default: [],
            index: true,
        },
        free_qr_generation_count: {
            type: Number,
            default: 0,
        },
        free_qr_last_generated_at: {
            type: Date,
            default: null,
        },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

UserSchema.index({ email: 1 });
UserSchema.index({ google_id: 1 });

const User = mongoose.model<IUser>('User', UserSchema);

export default User;
