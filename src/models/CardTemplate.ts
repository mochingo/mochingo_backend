import mongoose, { Schema, Document } from 'mongoose';
import { CardTemplateKey } from '../config/card-studio.config.js';

/**
 * One row per template. The registry in config/card-studio.config.ts decides WHICH templates exist and what
 * they support; this row holds what an admin can change: yearly price and whether it can be bought.
 */
export interface ICardTemplate extends Document {
    key: CardTemplateKey;
    name: string;
    tier: 'free' | 'premium';
    description: string;
    /** Yearly subscription price. A premium template with price 0 cannot be bought online (admins can still grant it). */
    price: number;
    currency: string;
    subscription_days: number;
    /** false = hidden from NEW purchases and renewals. Existing valid subscriptions keep working until they expire. */
    is_enabled: boolean;
    sort_order: number;
    created_at: Date;
    updated_at: Date;
}

const CardTemplateSchema = new Schema<ICardTemplate>(
    {
        key: { type: String, required: true, unique: true, index: true },
        name: { type: String, required: true, trim: true, maxlength: 60 },
        tier: { type: String, enum: ['free', 'premium'], required: true },
        description: { type: String, default: '', trim: true, maxlength: 300 },
        price: { type: Number, default: 0, min: 0 },
        currency: { type: String, default: 'INR', uppercase: true, trim: true },
        subscription_days: { type: Number, default: 365, min: 1 },
        is_enabled: { type: Boolean, default: true },
        sort_order: { type: Number, default: 0 },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const CardTemplate = mongoose.model<ICardTemplate>('CardTemplate', CardTemplateSchema, 'card_templates');
export default CardTemplate;
