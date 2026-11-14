import mongoose, { Schema, Document } from 'mongoose';

/**
 * One row per press of "Generate QR" on the public free QR generator (/qr-generator).
 * Free QR codes are static: they encode `url` directly, so this collection is purely
 * usage tracking (who generated what, and when). It never drives any redirect.
 */
export interface IFreeQrGeneration extends Document {
    user_id: mongoose.Types.ObjectId;
    url: string;
    pattern: 'square' | 'dotted' | 'rounded' | 'fluid';
    foreground: string;
    background: string;
    error_level: 'L' | 'M' | 'Q' | 'H';
    size: number;
    margin: number;
    created_at: Date;
    updated_at: Date;
}

const FreeQrGenerationSchema = new Schema<IFreeQrGeneration>(
    {
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        url: { type: String, required: true, trim: true, maxlength: 2000 },
        pattern: { type: String, enum: ['square', 'dotted', 'rounded', 'fluid'], default: 'square' },
        foreground: { type: String, default: '#000000' },
        background: { type: String, default: '#FFFFFF' },
        error_level: { type: String, enum: ['L', 'M', 'Q', 'H'], default: 'M' },
        size: { type: Number, default: 1024 },
        margin: { type: Number, default: 4 },
    },
    {
        timestamps: {
            createdAt: 'created_at',
            updatedAt: 'updated_at',
        },
    }
);

FreeQrGenerationSchema.index({ created_at: -1 });
FreeQrGenerationSchema.index({ user_id: 1, created_at: -1 });
FreeQrGenerationSchema.index({ url: 1 });

const FreeQrGeneration = mongoose.model<IFreeQrGeneration>(
    'FreeQrGeneration',
    FreeQrGenerationSchema,
    'free_qr_generations'
);

export default FreeQrGeneration;
