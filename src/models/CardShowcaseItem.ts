import mongoose, { Schema, Document } from 'mongoose';

/**
 * One entry of a template's showcase (a menu item, a project, a collection piece...). The same model serves every
 * template: what differs is how the template draws it. Items belong to ONE card AND ONE template, so switching
 * templates never mixes or loses them.
 */
export interface ICardShowcaseItem extends Document {
    card_id: mongoose.Types.ObjectId;
    /** Lower-case card token, kept alongside card_id for fast public lookups. */
    qr_token: string;
    owner_id: mongoose.Types.ObjectId;
    template_key: string;
    title: string;
    description: string;
    category: string;
    /** The photo button (a showcase link of the card) this item belongs to. Empty = shown under every button. */
    link_id: string;
    /** Shown as typed ("₹180", "From $20"); the platform does not do arithmetic on it. */
    price: string;
    images: string[];
    featured: boolean;
    visible: boolean;
    enquiry_label: string;
    enquiry_url: string;
    sort_order: number;
    created_at: Date;
    updated_at: Date;
}

const CardShowcaseItemSchema = new Schema<ICardShowcaseItem>(
    {
        card_id: { type: Schema.Types.ObjectId, ref: 'CardProfile', required: true },
        qr_token: { type: String, required: true, lowercase: true },
        owner_id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        template_key: { type: String, required: true },
        title: { type: String, required: true, trim: true },
        description: { type: String, default: '' },
        category: { type: String, default: '', trim: true },
        link_id: { type: String, default: '', trim: true },
        price: { type: String, default: '', trim: true },
        images: { type: [String], default: [] },
        featured: { type: Boolean, default: false },
        visible: { type: Boolean, default: true },
        enquiry_label: { type: String, default: '' },
        enquiry_url: { type: String, default: '' },
        sort_order: { type: Number, default: 0 },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } },
);

CardShowcaseItemSchema.index({ card_id: 1, template_key: 1, sort_order: 1 });
CardShowcaseItemSchema.index({ qr_token: 1, template_key: 1, visible: 1 });

const CardShowcaseItem = mongoose.model<ICardShowcaseItem>('CardShowcaseItem', CardShowcaseItemSchema, 'card_showcase_items');
export default CardShowcaseItem;
