import mongoose, { Schema, Document } from 'mongoose';

export type CardOrderStatus = 'pending' | 'paid' | 'cancelled';
export type CardOrderKind = 'purchase' | 'renewal';

/** One row per attempt to buy or renew a template subscription (online or recorded by an admin). */
export interface ICardTemplateOrder extends Document {
    order_no: string;
    user_id: mongoose.Types.ObjectId;
    template_key: string;
    kind: CardOrderKind;
    status: CardOrderStatus;
    source: 'online' | 'admin';
    /** Price and term are copied from the template when the order is created; later price changes do not affect it. */
    amount: number;
    currency: string;
    duration_days: number;
    /** Payment provider that owns this order ('dummy' now; 'cashfree' later). Admin-recorded orders use 'manual' / 'complimentary'. */
    provider: string;
    provider_ref: string | null;
    payment_mode: string | null;
    payment_reference: string | null;
    paid_at: Date | null;
    /** Set (atomically) by the single call that extends the subscription for this order. Stops double extensions. */
    applied_at: Date | null;
    fulfilment_error: string | null;
    note: string;
    created_by: string;
    created_at: Date;
    updated_at: Date;
}

const CardTemplateOrderSchema = new Schema<ICardTemplateOrder>(
    {
        order_no: { type: String, required: true, unique: true },
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        template_key: { type: String, required: true, index: true },
        kind: { type: String, enum: ['purchase', 'renewal'], required: true },
        status: { type: String, enum: ['pending', 'paid', 'cancelled'], default: 'pending', index: true },
        source: { type: String, enum: ['online', 'admin'], default: 'online' },
        amount: { type: Number, required: true, min: 0 },
        currency: { type: String, default: 'INR' },
        duration_days: { type: Number, required: true, min: 1 },
        provider: { type: String, required: true },
        provider_ref: { type: String, default: null },
        payment_mode: { type: String, default: null },
        payment_reference: { type: String, default: null },
        paid_at: { type: Date, default: null },
        applied_at: { type: Date, default: null },
        fulfilment_error: { type: String, default: null },
        note: { type: String, default: '', maxlength: 300 },
        created_by: { type: String, default: '' },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } }
);

CardTemplateOrderSchema.index({ user_id: 1, created_at: -1 });

export const CardTemplateOrder = mongoose.model<ICardTemplateOrder>(
    'CardTemplateOrder',
    CardTemplateOrderSchema,
    'card_template_orders'
);

/** Every payment attempt, including failed and cancelled ones, so the history is complete. */
const CardTemplatePaymentSchema = new Schema(
    {
        order_id: { type: Schema.Types.ObjectId, ref: 'CardTemplateOrder', required: true, index: true },
        user_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
        template_key: { type: String, required: true },
        provider: { type: String, required: true },
        provider_ref: { type: String, required: true },
        amount: { type: Number, required: true },
        currency: { type: String, default: 'INR' },
        status: { type: String, enum: ['paid', 'failed', 'cancelled'], required: true },
        mode: { type: String, default: null },
        reason: { type: String, default: null },
        raw: { type: Schema.Types.Mixed, default: null },
    },
    { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

/** A gateway reference can be recorded as paid only once, across all orders. */
CardTemplatePaymentSchema.index(
    { provider: 1, provider_ref: 1 },
    { unique: true, partialFilterExpression: { status: 'paid' } }
);

export const CardTemplatePayment = mongoose.model('CardTemplatePayment', CardTemplatePaymentSchema, 'card_template_payments');

/** Counter for order numbers, one row, no extra collection setup needed. */
const CardOrderCounterSchema = new Schema({ _id: { type: String }, seq: { type: Number, default: 0 } });
export const CardOrderCounter = mongoose.model('CardOrderCounter', CardOrderCounterSchema, 'card_order_counters');
