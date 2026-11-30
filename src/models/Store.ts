import mongoose, { Schema, Document } from 'mongoose';
import { EMPTY_FEATURES, EMPTY_LIMITS, StoreFeatures, StoreLimits } from '../config/store.config.js';

export type StoreStatus = 'draft' | 'active' | 'suspended';

export interface IStoreEditor {
    kind: 'owner' | 'admin';
    name: string;
    at: Date;
}

export interface IStoreSubscriptionEvent {
    at: Date;
    action: string;
    note: string;
    by: string;
}

export interface IStoreSubscription {
    plan_id?: mongoose.Types.ObjectId | null;
    plan_name: string;
    /** Snapshot copied from the plan, then adjusted by add-ons and admin overrides. */
    limits: StoreLimits;
    features: StoreFeatures;
    addons: { addon_id: mongoose.Types.ObjectId; name: string; added_at: Date }[];
    starts_at?: Date | null;
    expires_at?: Date | null;
    source: 'manual' | 'whatsapp' | 'gateway';
    payment_ref: string;
    amount: number;
    currency: string;
    history: IStoreSubscriptionEvent[];
}

export interface IStoreEnquirySettings {
    enabled: boolean;
    number: string;
    template: string;
    show_on_card: boolean;
    show_on_detail: boolean;
    floating: boolean;
}

export interface IStoreFilterDisplay {
    category: boolean;
    brand: boolean;
    price: boolean;
    availability: boolean;
}

export interface IStore extends Document {
    name: string;
    slug: string;
    description: string;
    logo_media_id?: mongoose.Types.ObjectId | null;
    phone: string;
    whatsapp: string;
    address: string;
    /** ISO 4217 currency code chosen by the store (INR, USD, AED...). */
    currency: string;
    owner_id?: mongoose.Types.ObjectId | null;
    invited_email?: string | null;
    status: StoreStatus;
    subscription: IStoreSubscription;
    settings: { enquiry: IStoreEnquirySettings; filters: IStoreFilterDisplay };
    /** Linked dynamic QR (optional). The store always has its own public URL as well. */
    qr_id?: mongoose.Types.ObjectId | null;
    created_by?: mongoose.Types.ObjectId | null;
    last_edited_by?: IStoreEditor | null;
    created_at: Date;
    updated_at: Date;
}

const SubscriptionSchema = new Schema<IStoreSubscription>(
    {
        plan_id: { type: Schema.Types.ObjectId, ref: 'StorePlan', default: null },
        plan_name: { type: String, default: '' },
        limits: { type: Schema.Types.Mixed, default: () => ({ ...EMPTY_LIMITS }) },
        features: { type: Schema.Types.Mixed, default: () => ({ ...EMPTY_FEATURES }) },
        addons: {
            type: [
                {
                    addon_id: { type: Schema.Types.ObjectId, ref: 'StoreAddon' },
                    name: String,
                    added_at: Date,
                    _id: false,
                },
            ],
            default: [],
        },
        starts_at: { type: Date, default: null },
        expires_at: { type: Date, default: null, index: true },
        source: { type: String, enum: ['manual', 'whatsapp', 'gateway'], default: 'manual' },
        payment_ref: { type: String, default: '' },
        amount: { type: Number, default: 0 },
        currency: { type: String, default: 'INR' },
        history: {
            type: [{ at: Date, action: String, note: String, by: String, _id: false }],
            default: [],
        },
    },
    { _id: false }
);

const StoreSchema = new Schema<IStore>(
    {
        name: { type: String, required: true, trim: true, maxlength: 100 },
        slug: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
        description: { type: String, default: '', trim: true, maxlength: 600 },
        logo_media_id: { type: Schema.Types.ObjectId, ref: 'StoreMedia', default: null },
        phone: { type: String, default: '', trim: true },
        whatsapp: { type: String, default: '', trim: true },
        address: { type: String, default: '', trim: true, maxlength: 300 },
        currency: { type: String, default: 'INR', uppercase: true, trim: true },
        owner_id: { type: Schema.Types.ObjectId, ref: 'User', default: null, index: true },
        invited_email: { type: String, default: null, lowercase: true, trim: true, index: true },
        status: { type: String, enum: ['draft', 'active', 'suspended'], default: 'draft', index: true },
        subscription: { type: SubscriptionSchema, default: () => ({}) },
        settings: {
            enquiry: {
                enabled: { type: Boolean, default: false },
                number: { type: String, default: '' },
                template: {
                    type: String,
                    default: "Hi, I'm interested in {product} ({price}). Is it available?",
                    maxlength: 300,
                },
                show_on_card: { type: Boolean, default: true },
                show_on_detail: { type: Boolean, default: true },
                floating: { type: Boolean, default: false },
            },
            /** Which built-in filter sections customers see on the store page. */
            filters: {
                category: { type: Boolean, default: true },
                brand: { type: Boolean, default: true },
                price: { type: Boolean, default: true },
                availability: { type: Boolean, default: true },
            },
        },
        qr_id: { type: Schema.Types.ObjectId, ref: 'DynamicQR', default: null },
        created_by: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
        last_edited_by: {
            type: { kind: String, name: String, at: Date, _id: false },
            default: null,
        },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

const Store = mongoose.model<IStore>('Store', StoreSchema, 'stores');
export default Store;
