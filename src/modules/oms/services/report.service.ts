import { Types } from 'mongoose';
import { STATUS_LABELS, type OrderStatus } from '../constants/order.constants.js';
import type { Permission } from '../constants/permissions.js';
import type { IConversionRate } from '../models/OmsMeta.js';
import { reportRepository, type ReportResult, type Slice } from '../repositories/report.repository.js';
import { can, type Actor } from '../types/index.js';
import { dateRange } from '../utils/dates.js';
import { roundMoney } from '../utils/money.js';
import { forbidden, notFound, OmsError } from '../utils/oms-error.js';
import { parseSort, toPage } from '../utils/query.js';
import { toCsv, toXlsx, type Cell } from '../utils/spreadsheet.js';
import { buildOrderFilter, castActorScope, type OrderQuery } from './order.service.js';
import { settingsService } from './settings.service.js';

export interface ReportQuery extends Omit<OrderQuery, 'queue'> { consolidate_to?: string; courier?: string }
type Row = Record<string, any>;

interface ReportDef {
    title: string;
    permission: Permission;
    defaultSort: string;
    sorts: Record<string, string>;
    /** Which total columns are money, and can therefore be converted. */
    moneyFields: string[];
    load(match: Record<string, unknown>, q: ReportQuery, timezone: string, sort: Record<string, 1 | -1>, slice: Slice): Promise<ReportResult<Row, Row & { currency: string }>>;
    columns: { header: string; value: (r: Row, timezone: string) => Cell }[];
}

const localDay = (d: Date | null, timeZone: string) => (d ? new Intl.DateTimeFormat('en-CA', { timeZone }).format(d) : '');
const words = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

const REPORTS: Record<string, ReportDef> = {
    sales: {
        title: 'Sales report', permission: 'reports.sales', defaultSort: '-date', moneyFields: ['product_sales', 'discounts', 'total_sales'],
        sorts: { date: 'date', orders: 'orders', total_sales: 'total_sales', discounts: 'discounts', product_sales: 'product_sales' },
        load: (match, _q, tz, sort, slice) => reportRepository.sales(match, tz, sort, slice),
        columns: [
            { header: 'Date', value: (r) => r.date }, { header: 'Currency', value: (r) => r.currency }, { header: 'Orders', value: (r) => r.orders },
            { header: 'Product sales', value: (r) => r.product_sales }, { header: 'Discounts', value: (r) => r.discounts }, { header: 'Total sales', value: (r) => r.total_sales },
        ],
    },
    orders: {
        title: 'Order report', permission: 'reports.orders', defaultSort: '-order_date', moneyFields: ['total_amount', 'amount_paid', 'balance'],
        sorts: { order_date: 'order_date', order_number: 'created_at', customer: 'customer', status: 'status', payment_status: 'payment_status', total_amount: 'total_amount' },
        load: (match, _q, _tz, sort, slice) => reportRepository.orders(match, sort, slice),
        columns: [
            { header: 'Order ID', value: (r) => r.order_number }, { header: 'Customer', value: (r) => r.customer }, { header: 'Order date', value: (r, tz) => localDay(r.order_date, tz) },
            { header: 'Order type', value: (r) => (r.is_custom ? 'Custom' : 'Standard') }, { header: 'Order status', value: (r) => STATUS_LABELS[r.status as OrderStatus] },
            { header: 'Payment status', value: (r) => words(r.payment_status) }, { header: 'Currency', value: (r) => r.currency },
            { header: 'Total order amount', value: (r) => r.total_amount }, { header: 'Paid', value: (r) => r.amount_paid }, { header: 'Balance', value: (r) => r.balance },
        ],
    },
    products: {
        title: 'Product-wise sales', permission: 'reports.products', defaultSort: '-net_sales', moneyFields: ['gross_sales', 'net_sales'],
        sorts: { product: 'product', sku: 'sku', quantity: 'quantity', gross_sales: 'gross_sales', net_sales: 'net_sales', orders: 'orders' },
        load: (match, q, _tz, sort, slice) => reportRepository.products(match, q.search, sort, slice),
        columns: [
            { header: 'Product', value: (r) => r.product }, { header: 'Variant', value: (r) => r.variant }, { header: 'SKU', value: (r) => r.sku },
            { header: 'Quantity sold', value: (r) => r.quantity }, { header: 'Orders', value: (r) => r.orders }, { header: 'Currency', value: (r) => r.currency },
            { header: 'Sales before discount', value: (r) => r.gross_sales }, { header: 'Sales value', value: (r) => r.net_sales },
        ],
    },
    shipping: {
        title: 'Shipping profit report', permission: 'reports.shipping', defaultSort: '-shipped_at', moneyFields: ['collected', 'collected_with_expense', 'expense', 'margin'],
        sorts: { shipped_at: 'shipped_at', courier: 'courier', collected: 'collected', expense: 'expense', margin: 'margin' },
        load: (match, _q, _tz, sort, slice) => reportRepository.shipping(match, sort, slice),
        columns: [
            { header: 'Order ID', value: (r) => r.order_number }, { header: 'Customer', value: (r) => r.customer }, { header: 'Shipping date', value: (r, tz) => localDay(r.shipped_at, tz) },
            { header: 'Courier', value: (r) => r.courier }, { header: 'Currency', value: (r) => r.currency }, { header: 'Shipping collected', value: (r) => r.collected },
            { header: 'Actual expense', value: (r) => r.expense ?? '' }, { header: 'Shipping margin', value: (r) => r.margin ?? '' },
        ],
    },
    incentives: {
        title: 'Sales person earnings', permission: 'reports.incentives', defaultSort: '-incentive', moneyFields: ['sales', 'incentive'],
        sorts: { person: 'person', orders: 'orders', sales: 'sales', incentive: 'incentive' },
        load: (match, q, _tz, sort, slice) => reportRepository.incentives(match, q.search, sort, slice),
        columns: [
            { header: 'Sales person', value: (r) => r.person }, { header: 'Orders', value: (r) => r.orders }, { header: 'Currency', value: (r) => r.currency }, { header: 'Sales', value: (r) => r.sales },
            { header: 'Incentive %', value: (r) => (r.lowest === r.highest ? r.lowest : `${r.lowest} to ${r.highest}`) }, { header: 'Earned', value: (r) => r.incentive },
        ],
    },
};
const EXPORT_LIMIT = 20_000;

/** Adds up totals in one currency, but only with rates an admin has written down, and says which ones were used. */
export const consolidate = (totals: (Row & { currency: string })[], to: string, fields: string[], rates: IConversionRate[]) => {
    const used: IConversionRate[] = [];
    const missing: string[] = [];
    const sum: Record<string, number> = Object.fromEntries(fields.map((f) => [f, 0]));
    // Orders and quantities have no currency: they add up as they are.
    const counts: Record<string, number> = {};
    for (const t of totals) {
        const rate = t.currency === to ? null : rates.find((r) => r.from === t.currency && r.to === to);
        if (t.currency !== to && !rate) {
            missing.push(t.currency);
            continue;
        }
        if (rate) used.push(rate);
        for (const f of fields) sum[f] += (t[f] ?? 0) * (rate?.rate ?? 1);
        for (const [k, v] of Object.entries(t)) if (typeof v === 'number' && !fields.includes(k)) counts[k] = (counts[k] ?? 0) + v;
    }
    return {
        currency: to, rates: used, missing_rates: missing,
        // A partial sum would look like a total, so there is none until every currency has a rate.
        totals: missing.length ? null : { ...counts, ...Object.fromEntries(fields.map((f) => [f, roundMoney(sum[f], to)])) },
    };
};

const definition = (actor: Actor, name: string): ReportDef => {
    const def = Object.prototype.hasOwnProperty.call(REPORTS, name) ? REPORTS[name] : undefined;
    if (!def) throw notFound('Report');
    if (!can(actor, def.permission)) throw forbidden('You do not have permission to see this report');
    return def;
};

const load = async (actor: Actor, name: string, def: ReportDef, q: ReportQuery, slice: Slice) => {
    const settings = await settingsService.get();
    const { from, to, search, ...rest } = q;
    // The shipping report is about when parcels left, not when orders were made; product and sales person search look at their own names.
    const byShipDate = name === 'shipping';
    const base = await buildOrderFilter(actor, { ...rest, ...(byShipDate ? {} : { from, to }), ...(['products', 'incentives'].includes(name) ? {} : { search }) });
    const and: Record<string, unknown>[] = [castActorScope(base, actor)];
    if (q.payment_status?.length) and.push({ payment_status: { $in: q.payment_status } });
    if (byShipDate) {
        const range = dateRange(from, to, settings.timezone);
        if (range) and.push({ 'shipping.shipped_at': range });
        if (q.courier) and.push(castCourier(q.courier));
    }
    const sort = parseSort(q.sort, def.sorts, def.defaultSort);
    // Grouped rows have no _id; order them by their own keys so that pages never overlap.
    const { _id: dir, ...main } = sort;
    const stable: Record<string, 1 | -1> = name === 'sales' ? { ...main, date: main.date ?? dir, currency: 1 } : name === 'products' ? { ...main, variant_id: 1, currency: 1 } : name === 'incentives' ? { ...main, person_id: 1, currency: 1 } : sort;
    const result = await def.load({ $and: and }, q, settings.timezone, stable, slice);
    const round = (r: Row) => {
        const out = { ...r };
        for (const f of def.moneyFields) if (typeof out[f] === 'number') out[f] = roundMoney(out[f], r.currency);
        return out as Row & { currency: string };
    };
    return { ...result, items: result.items.map(round), totals: result.totals.map(round), settings };
};
const castCourier = (id: string) => ({ 'shipping.courier': new Types.ObjectId(id) });

export const reportService = {
    async get(actor: Actor, name: string, q: ReportQuery) {
        const def = definition(actor, name);
        const { items, total, totals, settings } = await load(actor, name, def, q, { skip: (q.page - 1) * q.limit, limit: q.limit });
        return {
            ...toPage(items, total, q), totals,
            consolidated: q.consolidate_to ? consolidate(totals, q.consolidate_to, def.moneyFields, settings.conversion_rates) : null,
        };
    },

    async export(actor: Actor, name: string, q: ReportQuery & { format: 'csv' | 'xlsx' }) {
        const def = definition(actor, name);
        const { items, total, settings } = await load(actor, name, def, q, { skip: 0, limit: EXPORT_LIMIT });
        if (total > EXPORT_LIMIT) throw new OmsError(`This report has ${total} rows. Choose a shorter period (up to ${EXPORT_LIMIT} rows can be exported).`);
        const header = def.columns.map((c) => c.header);
        const rows = items.map((r) => def.columns.map((c) => c.value(r, settings.timezone)));
        const file = `mochingo-${name}-report${q.from ? `-${q.from}` : ''}${q.to ? `-to-${q.to}` : ''}.${q.format}`;
        return q.format === 'csv'
            ? { file, mime: 'text/csv; charset=utf-8', body: Buffer.from(toCsv(header, rows), 'utf8') }
            : { file, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: toXlsx(def.title, header, rows) };
    },
};
