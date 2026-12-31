import type { IOmsCourier } from '../models/OmsCourier.js';
import { publish } from '../integrations/events.js';
import { courierRepository } from '../repositories/meta.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import { can, type Actor } from '../types/index.js';
import { dateRange } from '../utils/dates.js';
import { diff } from '../utils/diff.js';
import { roundMoney, shippingMargin } from '../utils/money.js';
import { nameKey } from '../utils/name-key.js';
import { conflict, notFound, onField } from '../utils/oms-error.js';
import { parseSort, toPage, type PageQuery } from '../utils/query.js';
import { activityService } from './activity.service.js';
import { withOrder } from './order-lock.js';
import { buildOrderFilter, orderService } from './order.service.js';
import { settingsService } from './settings.service.js';
import { applyShipping, type ShippingInput } from './shipping-fields.js';

const FIELDS = ['courier_name', 'tracking_id', 'tracking_url', 'shipped_at', 'expected_delivery_at', 'delivered_at', 'notes'];
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));

export const shippingService = {
    async list(actor: Actor, q: PageQuery & { search?: string; from?: string; to?: string; status?: string[]; courier?: string; missing_expense?: boolean; sort?: string }) {
        const { timezone } = await settingsService.get();
        const { from, to, ...rest } = q;
        const base = await buildOrderFilter(actor, { ...rest, status: q.status ?? ['packed', 'shipped', 'delivered', 'returned'] });
        const and = [base, { pickup: { $ne: true } }] as Record<string, unknown>[];
        const range = dateRange(from, to, timezone);
        if (range) and.push({ 'shipping.shipped_at': range });
        if (q.courier) and.push({ 'shipping.courier': q.courier });
        if (q.missing_expense && can(actor, 'shipping.expense')) and.push({ 'shipping.shipped_at': { $ne: null }, 'shipping.actual_expense': null });
        const { items, total } = await orderRepository.list({ $and: and }, parseSort(q.sort, { shipped_at: 'shipping.shipped_at', order_date: 'order_date' }, '-order_date'), q);
        const costs = can(actor, 'shipping.expense');
        const amounts = can(actor, 'orders.view_amounts');
        return toPage(
            items.map((o) => {
                const { actual_expense, margin, ...shipping } = o.shipping;
                return {
                    _id: o._id, order_number: o.order_number, customer_name: o.customer_snapshot.name, whatsapp: o.customer_snapshot.whatsapp,
                    delivery_address: o.delivery_address, status: o.status, order_date: o.order_date, currency: o.currency,
                    shipping: { ...shipping, ...(costs ? { actual_expense, margin } : {}) }, ...(amounts ? { shipping_charged: o.shipping_charged } : {}),
                };
            }),
            total, q
        );
    },

    async update(actor: Actor, id: string, input: ShippingInput) {
        await orderService.assertVisible(actor, id);
        const { timezone } = await settingsService.get();
        const number = await withOrder(id, async (order, session) => {
            if (order.pickup) throw conflict('The customer picks this order up, so there is nothing to ship');
            if (['cancelled', 'order_created', 'customising'].includes(order.status)) throw conflict('Shipping details can be entered from packing onwards');
            if (input.shipped_at && !['shipped', 'delivered', 'returned'].includes(order.status)) throw onField('shipped_at', 'Mark the order as shipped to set a shipping date');
            if (input.delivered_at && !['delivered', 'returned'].includes(order.status)) throw onField('delivered_at', 'Mark the order as delivered to set a delivery date');
            const before = plain(order.shipping);
            await applyShipping(order, input, timezone);
            // Orders shipped before the tracking ID was required may stay without one.
            if (before.shipped_at && before.tracking_id && !order.shipping.tracking_id) throw onField('tracking_id', 'A shipped order needs its tracking ID');
            await order.save();
            const changes = diff(before, plain(order.shipping), FIELDS);
            if (Object.keys(changes).length) await activityService.log(actor, 'shipping.updated', { type: 'order', id, label: order.order_number }, changes, session);
            return order.order_number;
        });
        publish('shipping.updated', { order_id: id, order_number: number });
        return orderService.get(actor, id);
    },

    /** What the courier really charged, in the order's currency. Only known after shipment. */
    async setExpense(actor: Actor, id: string, expense: number) {
        await orderService.assertVisible(actor, id);
        await withOrder(id, async (order, session) => {
            if (!order.shipping.shipped_at) throw conflict('Enter the courier expense after the order has been shipped');
            const before = { actual_expense: order.shipping.actual_expense, margin: order.shipping.margin };
            order.shipping.actual_expense = roundMoney(expense, order.currency);
            order.shipping.margin = shippingMargin(order.currency, order.shipping_charged, order.shipping.actual_expense);
            await order.save();
            await activityService.log(actor, 'shipping.expense_updated', { type: 'order', id, label: order.order_number },
                diff(before, { actual_expense: order.shipping.actual_expense, margin: order.shipping.margin }, ['actual_expense', 'margin']), session);
        });
        return orderService.get(actor, id);
    },
};

const duplicateName = (err: any): never => {
    throw err?.code === 11000 ? onField('name', 'A courier with this name already exists', 409) : err;
};
export const courierService = {
    list: async () => (await courierRepository.list()).map(({ name_key: _k, ...c }) => c),
    async create(actor: Actor, input: Partial<IOmsCourier>) {
        const created = await courierRepository.create({ ...input, name_key: nameKey(input.name!) }).catch(duplicateName);
        await activityService.log(actor, 'courier.created', { type: 'courier', id: created._id, label: created.name });
        return created.toObject();
    },
    async update(actor: Actor, id: string, input: Partial<IOmsCourier>) {
        const before = await courierRepository.findById(id);
        if (!before) throw notFound('Courier');
        const after = (await courierRepository.update(id, { ...input, ...(input.name ? { name_key: nameKey(input.name) } : {}) }).catch(duplicateName))!;
        await activityService.log(actor, 'courier.updated', { type: 'courier', id, label: after.name }, diff(before, after, ['name', 'tracking_url_template', 'contact', 'is_active']));
        return after;
    },
};
