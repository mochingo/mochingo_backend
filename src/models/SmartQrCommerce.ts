/** Pricing, coupons, orders and payments for Smart QR. */
import mongoose, { Schema } from 'mongoose';
import { DEFAULT_POLICY, DEFAULT_SLAB_MINIMUMS, DEFAULT_TERMS } from '../config/smart-qr.config.js';

const timestamps = { createdAt: 'created_at', updatedAt: 'updated_at' };

// ─── Settings (one document) ─────────────────────────────────────────────────

const TermSchema = new Schema(
    {
        key: { type: String, required: true },
        label: { type: String, required: true },
        unit: { type: String, enum: ['day', 'month', 'year'], required: true },
        value: { type: Number, required: true, min: 1 },
        active: { type: Boolean, default: true },
    },
    { _id: false }
);

const PriceSchema = new Schema(
    {
        min_qty: { type: Number, required: true },
        level: { type: String, required: true },
        term_key: { type: String, required: true },
        price: { type: Number, required: true, min: 0 },
    },
    { _id: false }
);

const AutoOfferSchema = new Schema(
    {
        name: { type: String, required: true },
        type: { type: String, enum: ['percent', 'fixed'], required: true },
        value: { type: Number, required: true, min: 0 },
        term_keys: { type: [String], default: [] },
        min_qty: { type: Number, default: 1 },
        active: { type: Boolean, default: true },
    },
    { _id: false }
);

const TaxSchema = new Schema(
    {
        enabled: { type: Boolean, default: false },
        name: { type: String, default: 'GST' },
        rate: { type: Number, default: 18, min: 0, max: 100 },
        inclusive: { type: Boolean, default: false },
        business_name: { type: String, default: '' },
        gstin: { type: String, default: '' },
        address: { type: String, default: '' },
        hsn: { type: String, default: '' },
        invoice_prefix: { type: String, default: 'MCG-' },
        ask_customer_gstin: { type: Boolean, default: false },
    },
    { _id: false }
);

const SettingsSchema = new Schema(
    {
        singleton: { type: String, default: 'smart-qr', unique: true },
        currency: { type: String, default: 'INR' },
        terms: { type: [TermSchema], default: () => DEFAULT_TERMS.map((t) => ({ ...t })) },
        slab_minimums: { type: [Number], default: () => [...DEFAULT_SLAB_MINIMUMS] },
        prices: { type: [PriceSchema], default: [] },
        auto_offers: { type: [AutoOfferSchema], default: [] },
        tax: { type: TaxSchema, default: () => ({}) },
        policy_text: { type: String, default: DEFAULT_POLICY },
        invoice_counter: { type: Number, default: 0 },
        order_counter: { type: Number, default: 0 },
    },
    { timestamps, minimize: false }
);

export const SmartSettings = mongoose.model('SmartSettings', SettingsSchema, 'smart_settings');

// ─── Packages ────────────────────────────────────────────────────────────────

const SlotsSchema = new Schema(
    {
        basic: { type: Number, default: 0, min: 0 },
        count: { type: Number, default: 0, min: 0 },
        analytics: { type: Number, default: 0, min: 0 },
    },
    { _id: false }
);

export { SlotsSchema };

const PackageSchema = new Schema(
    {
        name: { type: String, required: true, trim: true, maxlength: 60 },
        description: { type: String, default: '', trim: true, maxlength: 200 },
        slots: { type: SlotsSchema, required: true },
        term_key: { type: String, required: true },
        /** fixed: `fixed_price` is the price. discount: grid price minus `discount_percent`. */
        price_mode: { type: String, enum: ['fixed', 'discount'], default: 'fixed' },
        fixed_price: { type: Number, default: 0, min: 0 },
        discount_percent: { type: Number, default: 0, min: 0, max: 100 },
        popular: { type: Boolean, default: false },
        active: { type: Boolean, default: true },
        sort: { type: Number, default: 0 },
    },
    { timestamps }
);

export const SmartPackage = mongoose.model('SmartPackage', PackageSchema, 'smart_packages');

// ─── Coupons ─────────────────────────────────────────────────────────────────

const CouponSchema = new Schema(
    {
        code: { type: String, required: true, unique: true, uppercase: true, trim: true, maxlength: 30 },
        description: { type: String, default: '', maxlength: 200 },
        type: { type: String, enum: ['percent', 'fixed'], required: true },
        value: { type: Number, required: true, min: 0 },
        max_discount: { type: Number, default: null },
        min_order: { type: Number, default: 0 },
        valid_from: { type: Date, default: null },
        valid_to: { type: Date, default: null },
        usage_limit: { type: Number, default: null },
        per_user_limit: { type: Number, default: null },
        applies_custom: { type: Boolean, default: true },
        applies_packages: { type: Boolean, default: true },
        /** Empty means every term. */
        term_keys: { type: [String], default: [] },
        /** Can be combined with an automatic offer or a discounted package. */
        stackable: { type: Boolean, default: false },
        renewal_eligible: { type: Boolean, default: false },
        active: { type: Boolean, default: true },
    },
    { timestamps }
);

export const SmartCoupon = mongoose.model('SmartCoupon', CouponSchema, 'smart_coupons');

// ─── Orders and payments ─────────────────────────────────────────────────────

const OrderSchema = new Schema(
    {
        order_no: { type: String, required: true, unique: true },
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        source: { type: String, enum: ['online', 'admin'], default: 'online' },
        kind: { type: String, enum: ['new', 'renew', 'upgrade'], required: true },
        status: { type: String, enum: ['pending', 'paid', 'cancelled', 'failed'], default: 'pending', index: true },
        licence_id: { type: Schema.Types.ObjectId, ref: 'SmartLicence', default: null, index: true },
        package_id: { type: Schema.Types.ObjectId, ref: 'SmartPackage', default: null },
        /** Price/term snapshot: later admin edits never change an existing order. */
        term: { type: TermSchema, required: true },
        slots: { type: SlotsSchema, required: true },
        upgrade: { type: Schema.Types.Mixed, default: null },
        lines: { type: [Schema.Types.Mixed], default: [] },
        amounts: { type: Schema.Types.Mixed, required: true },
        offer: { type: Schema.Types.Mixed, default: null },
        coupon_code: { type: String, default: null, index: true },
        tax: { type: Schema.Types.Mixed, default: null },
        billing: { type: Schema.Types.Mixed, default: {} },
        invoice_no: { type: String, default: null },
        payment_mode: { type: String, default: null },
        payment_reference: { type: String, default: null },
        paid_at: { type: Date, default: null },
        note: { type: String, default: '', maxlength: 500 },
        /** Set if money was recorded but the licence change could not be applied; needs an admin. */
        fulfilment_error: { type: String, default: null },
        created_by_admin: { type: Schema.Types.ObjectId, ref: 'Admin', default: null },
    },
    { timestamps, minimize: false }
);

export const SmartOrder = mongoose.model('SmartOrder', OrderSchema, 'smart_orders');

const PaymentSchema = new Schema(
    {
        order_id: { type: Schema.Types.ObjectId, ref: 'SmartOrder', required: true, index: true },
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        provider: { type: String, required: true },
        provider_ref: { type: String, required: true },
        amount: { type: Number, required: true },
        status: { type: String, enum: ['paid', 'failed'], required: true },
        mode: { type: String, default: null },
        reference: { type: String, default: null },
        raw: { type: Schema.Types.Mixed, default: null },
    },
    { timestamps }
);
PaymentSchema.index({ provider: 1, provider_ref: 1, status: 1 });

export const SmartPayment = mongoose.model('SmartPayment', PaymentSchema, 'smart_payments');
