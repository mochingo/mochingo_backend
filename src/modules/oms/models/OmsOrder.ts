import mongoose, { Schema, Types, type HydratedDocument } from 'mongoose';
import { CURRENCY_CODES, LINK_TYPES, ORDER_STATUSES, PAYMENT_STATUSES, type MovementType, type OrderStatus, type PaymentStatus } from '../constants/order.constants.js';
import type { IAddress } from './OmsCustomer.js';
import { timestamps } from './shared.js';

export interface ICustomisation {
    required: boolean;
    type: string;
    customer_text: string;
    logo_info: string;
    qr_url: string;
    instagram_url: string;
    google_review_url: string;
    design_instructions: string;
    reference_info: string;
    notes: string;
}

/** A link the customer gave for this product, for its QR code or NFC tag. */
export interface IItemLink { type: (typeof LINK_TYPES)[number]; url: string }

/** A part that went into one piece. Exactly one of `material` and `variant` is set. */
export interface IItemPart {
    material: Types.ObjectId | null;
    product: Types.ObjectId | null;
    variant: Types.ObjectId | null;
    name: string;
    variant_name: string;
    sku: string;
    unit: string;
    quantity: number;
}

/** Name, SKU and price are copies taken when the order was made. Later catalogue changes never touch them. */
export interface IOrderItem {
    _id: Types.ObjectId;
    product: Types.ObjectId;
    variant: Types.ObjectId;
    product_name: string;
    variant_name: string;
    sku: string;
    track_stock: boolean;
    /** Copied from the product each time the order is packed, so exactly these come back. They replace its own stock. */
    parts: IItemPart[];
    quantity: number;
    unit_price: number;
    line_total: number;
    customisation: ICustomisation;
    links: IItemLink[];
    files: Types.ObjectId[];
    /** Pieces already in the parcel while the order is being packed. All of them once the order is packed. */
    packed: number;
    /** The pieces that are not in the parcel yet cannot be packed, because there are none left. */
    out_of_stock: boolean;
}

export interface IShipping {
    courier: Types.ObjectId | null;
    courier_name: string;
    tracking_id: string;
    tracking_url: string;
    shipped_at: Date | null;
    expected_delivery_at: Date | null;
    delivered_at: Date | null;
    /** In the order's currency. Null until somebody enters it. */
    actual_expense: number | null;
    margin: number | null;
    notes: string;
}

export interface IStatusChange {
    from: OrderStatus | null;
    to: OrderStatus;
    by: Types.ObjectId;
    by_name: string;
    at: Date;
    remarks: string;
    override: boolean;
}

/** none → deducted (packed) → none (put back) or awaiting_inspection → inspected */
export const STOCK_STATES = ['none', 'deducted', 'awaiting_inspection', 'inspected'] as const;
export type StockState = (typeof STOCK_STATES)[number];

/** `pack` is rolled back by recovery; `restore` is finished by it. */
export interface IStockTask {
    kind: 'pack' | 'restore';
    movement: MovementType;
    /** `variant` is the raw material's id for a part that is one. */
    lines: { variant: Types.ObjectId; restock: number }[];
    final_state: StockState;
    reason: string;
    by: Types.ObjectId;
    by_name: string;
}

/** The address label. In the print queue while `queued_at` is set. */
export interface ILabel {
    queued_at: Date | null;
    queued_by_name: string;
    printed_at: Date | null;
    printed_by_name: string;
    prints: number;
}

/** An employee asked to delete the order. Only an admin does it, or keeps the order. */
export interface IDeleteRequest {
    status: 'waiting' | 'refused';
    reason: string;
    by: Types.ObjectId;
    by_name: string;
    at: Date;
    refused_by_name: string;
    note: string;
}

export interface IOmsOrder {
    _id: Types.ObjectId;
    order_number: string;
    request_id?: string;
    customer: Types.ObjectId;
    customer_snapshot: { name: string; whatsapp: string; email: string; type: string; business_name: string };
    /** Kept for a pickup too, as far as it is known. It may then be empty. */
    delivery_address: IAddress;
    /** The customer collects it at the office. `delivered` then means picked up. Missing on orders from before this existed. */
    pickup?: boolean;
    order_date: Date;
    is_custom: boolean;
    items: IOrderItem[];
    currency: string;
    product_subtotal: number;
    discount: number;
    final_product_amount: number;
    shipping_charged: number;
    total_amount: number;
    amount_paid: number;
    balance: number;
    payment_status: PaymentStatus;
    status: OrderStatus;
    status_history: IStatusChange[];
    shipping: IShipping;
    label: ILabel;
    assigned_to: Types.ObjectId | null;
    created_by: Types.ObjectId;
    /** Missing on orders from before sales persons existed. */
    sales_person?: Types.ObjectId | null;
    /** Copied from the sales person when chosen, so a new percentage only counts for new orders. */
    incentive_percent?: number;
    incentive_amount?: number;
    source?: Types.ObjectId | null;
    internal_notes: string;
    packing_notes: { _id: Types.ObjectId; text: string; by: Types.ObjectId; by_name: string; at: Date }[];
    stock_state: StockState;
    /** Goes up every time deducted stock is settled, so packing the order again is a new deduction. */
    stock_cycle: number;
    /** Set only while stock is changing without a transaction. Left behind by a crash, it tells recovery what to do. */
    stock_task: IStockTask | null;
    delete_request?: IDeleteRequest | null;
    lock?: { id: string; until: Date } | null;
    created_at: Date;
    updated_at: Date;
}
export type OrderDoc = HydratedDocument<IOmsOrder>;

const ref = (model: string, extra = {}) => ({ type: Schema.Types.ObjectId, ref: model, ...extra });
const text = (max: number) => ({ type: String, default: '', trim: true, maxlength: max });
const money = { type: Number, required: true, min: 0 };

const customisationSchema = new Schema<ICustomisation>(
    {
        required: { type: Boolean, default: false },
        type: text(120),
        customer_text: text(500),
        logo_info: text(1000),
        qr_url: text(2000),
        instagram_url: text(2000),
        google_review_url: text(2000),
        design_instructions: text(4000),
        reference_info: text(2000),
        notes: text(2000),
    },
    { _id: false }
);

const itemSchema = new Schema<IOrderItem>({
    product: ref('OmsProduct', { required: true }),
    variant: ref('OmsVariant', { required: true }),
    product_name: { type: String, required: true },
    variant_name: { type: String, default: '' },
    sku: { type: String, required: true },
    track_stock: { type: Boolean, required: true },
    parts: {
        type: [new Schema<IItemPart>({
            material: ref('OmsMaterial', { default: null }), product: ref('OmsProduct', { default: null }), variant: ref('OmsVariant', { default: null }),
            name: { type: String, required: true }, variant_name: { type: String, default: '' }, sku: { type: String, default: '' }, unit: { type: String, default: '' },
            quantity: { type: Number, required: true, min: 1 },
        }, { _id: false })],
        default: [],
    },
    quantity: { type: Number, required: true, min: 1 },
    unit_price: money,
    line_total: money,
    customisation: { type: customisationSchema, default: () => ({}) },
    links: { type: [new Schema<IItemLink>({ type: { type: String, enum: LINK_TYPES, required: true }, url: { type: String, required: true, maxlength: 2100 } }, { _id: false })], default: [] },
    files: { type: [ref('OmsFile')], default: [] },
    packed: { type: Number, default: 0, min: 0 },
    out_of_stock: { type: Boolean, default: false },
});

const shippingSchema = new Schema<IShipping>(
    {
        courier: ref('OmsCourier', { default: null }),
        courier_name: text(120),
        tracking_id: text(120),
        tracking_url: text(2000),
        shipped_at: { type: Date, default: null },
        expected_delivery_at: { type: Date, default: null },
        delivered_at: { type: Date, default: null },
        actual_expense: { type: Number, default: null, min: 0 },
        margin: { type: Number, default: null },
        notes: text(2000),
    },
    { _id: false }
);

const labelSchema = new Schema<ILabel>(
    {
        queued_at: { type: Date, default: null },
        queued_by_name: text(120),
        printed_at: { type: Date, default: null },
        printed_by_name: text(120),
        prints: { type: Number, default: 0, min: 0 },
    },
    { _id: false }
);

const schema = new Schema<IOmsOrder>(
    {
        order_number: { type: String, required: true, unique: true, immutable: true },
        request_id: { type: String },
        customer: ref('OmsCustomer', { required: true }),
        customer_snapshot: {
            name: { type: String, required: true },
            whatsapp: { type: String, required: true },
            email: { type: String, default: '' },
            type: { type: String, default: 'individual' },
            business_name: { type: String, default: '' },
        },
        delivery_address: {
            country: { type: String, required: true },
            state: { type: String, default: '' },
            city: { type: String, default: '' },
            address: { type: String, default: '' },
            postal_code: { type: String, default: '' },
        },
        pickup: { type: Boolean, default: false },
        order_date: { type: Date, required: true },
        is_custom: { type: Boolean, default: false },
        items: { type: [itemSchema], validate: { validator: (v: unknown[]) => v.length > 0, message: 'An order needs at least one product' } },
        currency: { type: String, enum: CURRENCY_CODES, required: true },
        product_subtotal: money,
        discount: money,
        final_product_amount: money,
        shipping_charged: money,
        total_amount: money,
        amount_paid: { type: Number, default: 0, min: 0 },
        balance: { type: Number, required: true },
        payment_status: { type: String, enum: PAYMENT_STATUSES, default: 'unpaid' },
        status: { type: String, enum: ORDER_STATUSES, default: 'order_created' },
        status_history: {
            type: [
                new Schema(
                    {
                        from: { type: String, default: null },
                        to: { type: String, required: true },
                        by: ref('OmsUser', { required: true }),
                        by_name: { type: String, required: true },
                        at: { type: Date, required: true },
                        remarks: text(1000),
                        override: { type: Boolean, default: false },
                    },
                    { _id: false }
                ),
            ],
            default: [],
        },
        shipping: { type: shippingSchema, default: () => ({}) },
        label: { type: labelSchema, default: () => ({}) },
        assigned_to: ref('OmsUser', { default: null }),
        created_by: ref('OmsUser', { required: true }),
        sales_person: ref('OmsSalesPerson', { default: null }),
        incentive_percent: { type: Number, default: 0, min: 0, max: 100 },
        incentive_amount: { type: Number, default: 0, min: 0 },
        source: ref('OmsOrderSource', { default: null }),
        internal_notes: text(4000),
        packing_notes: {
            type: [new Schema({ text: { type: String, required: true, maxlength: 1000 }, by: ref('OmsUser'), by_name: String, at: Date })],
            default: [],
        },
        stock_state: { type: String, enum: STOCK_STATES, default: 'none' },
        stock_cycle: { type: Number, default: 1 },
        stock_task: {
            type: new Schema(
                {
                    kind: { type: String, enum: ['pack', 'restore'], required: true },
                    movement: { type: String, required: true },
                    lines: { type: [new Schema({ variant: ref('OmsVariant'), restock: Number }, { _id: false })], default: [] },
                    final_state: { type: String, enum: STOCK_STATES, required: true },
                    reason: { type: String, default: '' },
                    by: ref('OmsUser', { required: true }),
                    by_name: { type: String, required: true },
                },
                { _id: false }
            ),
            default: null,
        },
        delete_request: {
            type: new Schema<IDeleteRequest>(
                { status: { type: String, enum: ['waiting', 'refused'], required: true }, reason: text(500), by: ref('OmsUser', { required: true }), by_name: text(120), at: { type: Date, required: true }, refused_by_name: text(120), note: text(500) },
                { _id: false }
            ),
            default: null,
        },
        lock: { type: new Schema({ id: String, until: Date }, { _id: false }), default: null, select: false },
    },
    { timestamps, optimisticConcurrency: true }
);

schema.index({ request_id: 1 }, { unique: true, partialFilterExpression: { request_id: { $type: 'string' } } });
schema.index({ status: 1, order_date: -1 });
schema.index({ order_date: -1 });
schema.index({ customer: 1, order_date: -1 });
schema.index({ assigned_to: 1, status: 1 });
schema.index({ 'customer_snapshot.whatsapp': 1 });
schema.index({ currency: 1, order_date: -1 });
schema.index({ 'shipping.shipped_at': -1 });
schema.index({ 'label.queued_at': 1 }, { partialFilterExpression: { 'label.queued_at': { $type: 'date' } } });
schema.index({ 'items.product': 1 });
schema.index({ 'delete_request.status': 1 }, { partialFilterExpression: { 'delete_request.status': 'waiting' } });
schema.index({ sales_person: 1, order_date: -1 });
schema.index({ stock_task: 1 }, { partialFilterExpression: { stock_task: { $type: 'object' } } });

export default mongoose.model<IOmsOrder>('OmsOrder', schema, 'oms_orders');
