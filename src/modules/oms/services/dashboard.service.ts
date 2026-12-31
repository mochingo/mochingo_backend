import { draftRepository } from '../repositories/draft.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import { reportRepository } from '../repositories/report.repository.js';
import { can, type Actor } from '../types/index.js';
import { dateRange, today } from '../utils/dates.js';
import { roundMoney } from '../utils/money.js';
import { inventoryService } from './inventory.service.js';
import { materialService } from './material.service.js';
import { IN_PRINT_QUEUE, LABEL_PERMISSIONS } from './label.service.js';
import { delayedFilter, draftScope, QUEUES } from './order-rules.js';
import { buildOrderFilter, castActorScope } from './order.service.js';
import { settingsService } from './settings.service.js';

export const dashboardService = {
    /** Defaults to the current month in the business time zone. Money needs `reports.sales`. */
    async get(actor: Actor, q: { from?: string; to?: string }) {
        const { timezone } = await settingsService.get();
        const now = today(timezone);
        const from = q.from ?? (q.to ? undefined : `${now.slice(0, 7)}-01`);
        const to = q.to ?? now;
        const match = castActorScope(await buildOrderFilter(actor, { from, to }), actor);
        const seesMoney = can(actor, 'reports.sales');
        const seesStock = can(actor, 'inventory.view');
        const all = { skip: 0, limit: 1000 };

        const [counts, money, received, trend, products, alerts] = await Promise.all([
            reportRepository.statusCounts(match),
            seesMoney ? reportRepository.money(match) : null,
            seesMoney ? reportRepository.receivedInPeriod(dateRange(from, to, timezone)) : null,
            seesMoney ? reportRepository.sales(match, timezone, { date: 1, currency: 1 }, all) : null,
            can(actor, 'reports.products') ? reportRepository.products(match, undefined, { quantity: -1, variant_id: 1, currency: 1 }, { skip: 0, limit: 5 }) : null,
            seesStock ? inventoryService.lowStock(6) : null,
        ]);
        const count = (test: (s: string, custom: boolean) => boolean) => counts.filter((c) => test(c._id.status, c._id.is_custom)).reduce((n, c) => n + c.count, 0);
        const status = (name: string) => count((s) => s === name);

        return {
            range: { from: from ?? null, to },
            orders: {
                total: count(() => true),
                customising: status('customising'),
                new_custom: count((s, custom) => s === 'order_created' && custom),
                to_pack: count((s, custom) => s === 'packing' || (s === 'order_created' && !custom)),
                packed: status('packed'),
                shipped: status('shipped'),
                delivered: status('delivered'),
                cancelled: status('cancelled'),
                returned: status('returned'),
            },
            sales: money && received
                ? [...new Set([...money.map((m) => m.currency), ...received.map((r) => r.currency)])].sort().map((currency) => {
                      const m = money.find((x) => x.currency === currency);
                      const round = (n = 0) => roundMoney(n, currency);
                      return {
                          currency, total_sales: round(m?.total_sales), order_value: round(m?.order_value), collected: round(m?.collected),
                          outstanding: round(m?.outstanding), received_in_period: round(received.find((r) => r.currency === currency)?.amount),
                      };
                  })
                : null,
            trend: trend?.items.map((t) => ({ date: t.date, currency: t.currency, orders: t.orders, total_sales: roundMoney(t.total_sales, t.currency) })) ?? null,
            top_products: products?.items.map((p) => ({
                product: p.product, variant: p.variant, sku: p.sku, quantity: p.quantity, currency: p.currency,
                ...(seesMoney ? { net_sales: roundMoney(p.net_sales, p.currency) } : {}),
            })) ?? null,
            stock_alerts: alerts,
        };
    },

    /** The bell: live to-dos for this employee. Nothing is stored, so nothing goes stale. */
    async notifications(actor: Actor) {
        const [scope, { delayed_after_days: days }] = await Promise.all([buildOrderFilter(actor, {}), settingsService.get()]);
        const orders = async (extra: Record<string, unknown>) => (can(actor, 'orders.view') ? orderRepository.count({ $and: [scope, extra] }) : 0);
        const [delayed, incomplete, assigned, toPack, waitingStock, toShip, toPickup, toDelete, inspect, labels, expense, stock, materials] = await Promise.all([
            orders(delayedFilter(days)),
            can(actor, 'orders.view') ? draftRepository.count(draftScope(actor)) : 0,
            orders({ assigned_to: actor.id, status: { $in: ['order_created', 'customising', 'packing', 'packed'] } }),
            can(actor, 'orders.pack') ? orders(QUEUES.to_pack) : 0,
            can(actor, 'orders.pack') || can(actor, 'orders.update_status') || can(actor, 'inventory.adjust') ? orders(QUEUES.waiting_stock) : 0,
            can(actor, 'shipping.update') ? orders(QUEUES.to_ship) : 0,
            can(actor, 'shipping.update') || can(actor, 'orders.update_status') ? orders(QUEUES.to_pickup) : 0,
            actor.role === 'admin' ? orders(QUEUES.to_delete) : 0,
            can(actor, 'inventory.adjust') ? orders(QUEUES.to_inspect) : 0,
            LABEL_PERMISSIONS.some((p) => can(actor, p)) ? orders(IN_PRINT_QUEUE) : 0,
            can(actor, 'shipping.expense') ? orders({ 'shipping.shipped_at': { $ne: null }, 'shipping.actual_expense': null }) : 0,
            can(actor, 'inventory.view') ? inventoryService.lowStock(1).then((s) => s.total) : 0,
            can(actor, 'inventory.view') ? materialService.countLow() : 0,
        ]);
        const all = [
            { key: 'to_delete', count: toDelete, text: 'waiting for you to approve deleting', link: '/orders?queue=to_delete' },
            { key: 'delayed', count: delayed, text: `with no status change for ${days} ${days === 1 ? 'day' : 'days'} or more`, link: '/orders?queue=delayed' },
            { key: 'incomplete', count: incomplete, text: 'unfinished, details still missing', link: '/orders?queue=incomplete' },
            { key: 'assigned', count: assigned, text: 'assigned to you and still open', link: '/orders?assigned_to=me&queue=open' },
            { key: 'to_pack', count: toPack, text: 'waiting to be packed', link: '/orders?queue=to_pack' },
            { key: 'waiting_stock', count: waitingStock, text: 'waiting for products that are out of stock', link: '/orders?queue=waiting_stock' },
            { key: 'to_ship', count: toShip, text: 'packed and ready for the courier', link: '/orders?queue=to_ship' },
            { key: 'to_pickup', count: toPickup, text: 'ready for the customer to pick up', link: '/orders?queue=to_pickup' },
            { key: 'inspect', count: inspect, text: 'with goods to inspect', link: '/orders?queue=to_inspect' },
            { key: 'labels', count: labels, text: labels === 1 ? 'address waiting to be printed' : 'addresses waiting to be printed', link: '/shipping/labels' },
            { key: 'expense', count: expense, text: 'shipped without a courier expense', link: '/shipping?missing_expense=true' },
            { key: 'stock', count: stock, text: 'low on stock', link: '/inventory?low=true' },
            { key: 'materials', count: materials, text: materials === 1 ? 'raw material running low' : 'raw materials running low', link: '/inventory/materials?low=true' },
        ];
        return all.filter((n) => n.count > 0);
    },
};
