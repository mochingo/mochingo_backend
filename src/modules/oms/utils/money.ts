import { CURRENCIES, type PaymentStatus } from '../constants/order.constants.js';
import { OmsError, onField } from './oms-error.js';

/** All arithmetic happens in whole minor units (paise, fils, cents), so 0.1 + 0.2 problems cannot appear. */
export const toMinor = (amount: number, currency: string): number => Math.round(Number((amount * 10 ** (CURRENCIES[currency] ?? 2)).toFixed(4)));
export const fromMinor = (minor: number, currency: string): number => minor / 10 ** (CURRENCIES[currency] ?? 2);
export const roundMoney = (amount: number, currency: string): number => fromMinor(toMinor(amount, currency), currency);
export const addMoney = (currency: string, ...amounts: number[]): number =>
    fromMinor(amounts.reduce((sum, a) => sum + toMinor(a, currency), 0), currency);

export interface OrderTotals {
    line_totals: number[];
    product_subtotal: number;
    final_product_amount: number;
    discount: number;
    shipping_charged: number;
    total_amount: number;
}

/** The single place where an order's amounts are computed. */
export const computeTotals = (
    currency: string,
    items: { quantity: number; unit_price: number }[],
    finalProductAmount: number | null | undefined,
    shippingCharged: number
): OrderTotals => {
    const lines = items.map((i) => toMinor(i.unit_price, currency) * i.quantity);
    const subtotal = lines.reduce((a, b) => a + b, 0);
    const final = finalProductAmount === null || finalProductAmount === undefined ? subtotal : toMinor(finalProductAmount, currency);
    const shipping = toMinor(shippingCharged, currency);
    if (lines.some((l) => l < 0) || final < 0 || shipping < 0) throw new OmsError('Amounts cannot be negative');
    if (final > subtotal) {
        throw onField('final_product_amount', 'The final product amount cannot be higher than the product subtotal. Raise the unit prices instead.');
    }
    const money = (m: number) => fromMinor(m, currency);
    return {
        line_totals: lines.map(money),
        product_subtotal: money(subtotal),
        final_product_amount: money(final),
        discount: money(subtotal - final),
        shipping_charged: money(shipping),
        total_amount: money(final + shipping),
    };
};

export const paymentState = (currency: string, total: number, paid: number): { balance: number; payment_status: PaymentStatus } => {
    const t = toMinor(total, currency);
    const p = toMinor(paid, currency);
    const payment_status: PaymentStatus = p > t ? 'overpaid' : p === t ? 'paid' : p > 0 ? 'partially_paid' : 'unpaid';
    return { balance: fromMinor(t - p, currency), payment_status };
};

/** Margin on shipping only. Never mixed with product profit. */
export const shippingMargin = (currency: string, collected: number, expense: number | null | undefined): number | null =>
    expense === null || expense === undefined ? null : fromMinor(toMinor(collected, currency) - toMinor(expense, currency), currency);
