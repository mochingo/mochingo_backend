import type { PipelineStage } from 'mongoose';
import OmsOrder from '../models/OmsOrder.js';
import OmsPayment from '../models/OmsPayment.js';
import { VOID_STATUSES } from '../constants/order.constants.js';
import { containsRegex } from '../utils/query.js';

type Match = Record<string, unknown>;
type Sort = Record<string, 1 | -1>;
export interface Slice { skip: number; limit: number }
export interface ReportResult<Row, Total> { items: Row[]; total: number; totals: Total[] }

/** Cancelled and returned orders are never sales. */
const confirmed = (match: Match): Match => ({ $and: [match, { status: { $nin: VOID_STATUSES } }] });

const run = async <Row, Total>(base: PipelineStage[], rows: PipelineStage[], totals: PipelineStage[], sort: Sort, slice: Slice): Promise<ReportResult<Row, Total>> => {
    const [res] = await OmsOrder.aggregate([
        ...base,
        {
            $facet: {
                items: [...rows, { $sort: sort }, { $skip: slice.skip }, { $limit: slice.limit }],
                count: [...rows, { $count: 'n' }],
                totals: [...totals, { $sort: { currency: 1 } }],
            } as any,
        },
    ]).allowDiskUse(true);
    return { items: res.items, total: res.count[0]?.n ?? 0, totals: res.totals };
};

const salesSums = {
    orders: { $sum: 1 }, product_sales: { $sum: '$product_subtotal' }, discounts: { $sum: '$discount' }, total_sales: { $sum: '$final_product_amount' },
};
export interface SalesTotal { currency: string; orders: number; product_sales: number; discounts: number; total_sales: number }
export interface SalesRow extends SalesTotal { date: string }

const fields = (names: string[]) => Object.fromEntries(names.map((n) => [n, 1]));

export const reportRepository = {
    sales: (match: Match, timezone: string, sort: Sort, slice: Slice) =>
        run<SalesRow, SalesTotal>(
            [{ $match: confirmed(match) }],
            [
                { $group: { _id: { date: { $dateToString: { date: '$order_date', format: '%Y-%m-%d', timezone } }, currency: '$currency' }, ...salesSums } },
                { $project: { _id: 0, date: '$_id.date', currency: '$_id.currency', ...fields(Object.keys(salesSums)) } },
            ],
            [{ $group: { _id: '$currency', ...salesSums } }, { $project: { _id: 0, currency: '$_id', ...fields(Object.keys(salesSums)) } }],
            sort, slice
        ),

    orders: (match: Match, sort: Sort, slice: Slice) =>
        run<Record<string, any>, { currency: string; orders: number; total_amount: number; amount_paid: number; balance: number }>(
            [{ $match: match }],
            [{
                $project: {
                    order_number: 1, customer: '$customer_snapshot.name', order_date: 1, is_custom: 1, pickup: 1, status: 1, payment_status: 1, currency: 1,
                    total_amount: 1, amount_paid: 1, balance: 1, created_at: 1,
                },
            }],
            [
                { $match: { status: { $nin: VOID_STATUSES } } },
                { $group: { _id: '$currency', orders: { $sum: 1 }, total_amount: { $sum: '$total_amount' }, amount_paid: { $sum: '$amount_paid' }, balance: { $sum: { $max: ['$balance', 0] } } } },
                { $project: { _id: 0, currency: '$_id', orders: 1, total_amount: 1, amount_paid: 1, balance: 1 } },
            ],
            sort, slice
        ),

    /**
     * An order's discount is spread over its lines in proportion to their value, so the "net" column adds up to Total Sales.
     */
    products: (match: Match, search: string | undefined, sort: Sort, slice: Slice) => {
        const rx = search?.trim() ? containsRegex(search) : null;
        const net = { $cond: [{ $gt: ['$product_subtotal', 0] }, { $multiply: ['$items.line_total', { $divide: ['$final_product_amount', '$product_subtotal'] }] }, 0] };
        return run<Record<string, any>, { currency: string; quantity: number; gross_sales: number; net_sales: number }>(
            [
                { $match: confirmed(match) },
                { $unwind: '$items' },
                ...(rx ? [{ $match: { $or: [{ 'items.product_name': rx }, { 'items.variant_name': rx }, { 'items.sku': rx }] } }] : []),
            ],
            [
                { $sort: { order_date: 1 } },
                {
                    $group: {
                        _id: { variant: '$items.variant', currency: '$currency' }, product: { $last: '$items.product_name' }, variant: { $last: '$items.variant_name' }, sku: { $last: '$items.sku' },
                        quantity: { $sum: '$items.quantity' }, gross_sales: { $sum: '$items.line_total' }, net_sales: { $sum: net }, order_ids: { $addToSet: '$_id' },
                    },
                },
                { $project: { _id: 0, variant_id: '$_id.variant', currency: '$_id.currency', product: 1, variant: 1, sku: 1, quantity: 1, gross_sales: 1, net_sales: 1, orders: { $size: '$order_ids' } } },
            ],
            [
                { $group: { _id: '$currency', quantity: { $sum: '$items.quantity' }, gross_sales: { $sum: '$items.line_total' }, net_sales: { $sum: net } } },
                { $project: { _id: 0, currency: '$_id', quantity: 1, gross_sales: 1, net_sales: 1 } },
            ],
            sort, slice
        );
    },

    /** Margin totals use only orders whose courier expense is known; the others are counted as pending. */
    shipping: (match: Match, sort: Sort, slice: Slice) => {
        const known = { $ne: ['$shipping.actual_expense', null] };
        return run<Record<string, any>, { currency: string; orders: number; collected: number; collected_with_expense: number; expense: number; margin: number; pending: number }>(
            [{ $match: { $and: [match, { 'shipping.shipped_at': { $ne: null } }] } }],
            [{
                $project: {
                    order_number: 1, customer: '$customer_snapshot.name', status: 1, currency: 1, shipped_at: '$shipping.shipped_at', courier: '$shipping.courier_name',
                    collected: '$shipping_charged', expense: '$shipping.actual_expense', margin: '$shipping.margin',
                },
            }],
            [
                {
                    $group: {
                        _id: '$currency', orders: { $sum: 1 }, collected: { $sum: '$shipping_charged' }, collected_with_expense: { $sum: { $cond: [known, '$shipping_charged', 0] } },
                        expense: { $sum: '$shipping.actual_expense' }, margin: { $sum: '$shipping.margin' }, pending: { $sum: { $cond: [known, 0, 1] } },
                    },
                },
                { $project: { _id: 0, currency: '$_id', orders: 1, collected: 1, collected_with_expense: 1, expense: 1, margin: 1, pending: 1 } },
            ],
            sort, slice
        );
    },

    /** One line per sales person and currency. The amounts were fixed on each order, so a new percentage does not change the past. */
    incentives: (match: Match, search: string | undefined, sort: Sort, slice: Slice) => {
        const sums = { orders: { $sum: 1 }, sales: { $sum: '$final_product_amount' }, incentive: { $sum: '$incentive_amount' } };
        return run<Record<string, any>, { currency: string; orders: number; sales: number; incentive: number }>(
            [
                { $match: confirmed({ $and: [match, { sales_person: { $ne: null } }] }) },
                { $lookup: { from: 'oms_sales_persons', localField: 'sales_person', foreignField: '_id', as: 'person' } },
                { $set: { person: { $first: '$person.name' } } },
                ...(search?.trim() ? [{ $match: { person: containsRegex(search) } }] : []),
            ],
            [
                { $group: { _id: { id: '$sales_person', currency: '$currency' }, person: { $first: '$person' }, lowest: { $min: '$incentive_percent' }, highest: { $max: '$incentive_percent' }, ...sums } },
                { $project: { _id: 0, person_id: '$_id.id', currency: '$_id.currency', person: 1, lowest: 1, highest: 1, ...fields(Object.keys(sums)) } },
            ],
            [{ $group: { _id: '$currency', ...sums } }, { $project: { _id: 0, currency: '$_id', ...fields(Object.keys(sums)) } }],
            sort, slice
        );
    },

    statusCounts: (match: Match) =>
        OmsOrder.aggregate<{ _id: { status: string; is_custom: boolean }; count: number }>([
            { $match: match },
            { $group: { _id: { status: '$status', is_custom: '$is_custom' }, count: { $sum: 1 } } },
        ]),
    money: (match: Match) =>
        OmsOrder.aggregate<{ currency: string; total_sales: number; order_value: number; collected: number; outstanding: number }>([
            { $match: confirmed(match) },
            {
                $group: {
                    _id: '$currency', total_sales: { $sum: '$final_product_amount' }, order_value: { $sum: '$total_amount' },
                    collected: { $sum: '$amount_paid' }, outstanding: { $sum: { $max: ['$balance', 0] } },
                },
            },
            { $project: { _id: 0, currency: '$_id', total_sales: 1, order_value: 1, collected: 1, outstanding: 1 } },
            { $sort: { currency: 1 } },
        ]),
    receivedInPeriod: (range: unknown) =>
        OmsPayment.aggregate<{ currency: string; amount: number }>([
            { $match: { status: 'successful', ...(range ? { paid_at: range } : {}) } as any },
            { $group: { _id: '$currency', amount: { $sum: '$amount' } } },
            { $project: { _id: 0, currency: '$_id', amount: 1 } },
        ]),
};
