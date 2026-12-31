import { paymentRepository } from '../repositories/payment.repository.js';
import { draftRepository } from '../repositories/draft.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import { reportRepository } from '../repositories/report.repository.js';
import { VOID_STATUSES, type OrderStatus } from '../constants/order.constants.js';
import type { IOmsOrder } from '../models/OmsOrder.js';
import { dateRange, today } from '../utils/dates.js';
import { addMoney, roundMoney } from '../utils/money.js';
import { delayedFilter, QUEUES } from './order-rules.js';
import { settingsService } from './settings.service.js';

const EVENTS = ['added', 'packed', 'shipped', 'delivered', 'picked_up', 'cancelled', 'returned'] as const;
type Event = (typeof EVENTS)[number];

/** One business day for the admin: what happened on it, and what is still waiting right now. */
export const daySummary = async (day?: string) => {
    const { timezone, delayed_after_days } = await settingsService.get();
    const date = day ?? today(timezone);
    const range = dateRange(date, date, timezone)!;
    const count = (q: Record<string, unknown>) => orderRepository.count(q);
    const [orders, received, open, to_customise, to_pack, waiting_stock, to_ship, to_pickup, on_the_way, delayed, incomplete] = await Promise.all([
        orderRepository.changedIn(range), paymentRepository.receivedByMethod(range), reportRepository.money({}),
        count(QUEUES.to_customise), count(QUEUES.to_pack), count(QUEUES.waiting_stock), count(QUEUES.to_ship), count(QUEUES.to_pickup), count({ status: 'shipped' }), count(delayedFilter(delayed_after_days)), draftRepository.count({}),
    ]);
    const inDay = (at: Date) => at >= range.$gte! && at < range.$lt!;
    // Moved there and back on one day: still one order, with the last person who did it.
    const eventOf = (o: IOmsOrder, to: OrderStatus): Event | OrderStatus => (to === 'delivered' && o.pickup ? 'picked_up' : to);
    const done = (o: IOmsOrder, event: Event) => o.status_history.filter((h) => inDay(h.at) && (event === 'added' ? h.from === null : h.from !== null && eventOf(o, h.to) === event)).at(-1);
    const events = Object.fromEntries(EVENTS.map((event) => [event, orders.flatMap((o) => {
        const h = done(o, event);
        return h ? [{ _id: String(o._id), order_number: o.order_number, customer: o.customer_snapshot.name, by: h.by_name, at: h.at, status: o.status, pickup: Boolean(o.pickup), currency: o.currency, total_amount: o.total_amount }] : [];
    }).sort((a, b) => a.at.getTime() - b.at.getTime())])) as Record<Event, { _id: string; order_number: string; customer: string; by: string; at: Date; status: OrderStatus; pickup: boolean; currency: string; total_amount: number }[]>;
    const valid = events.added.filter((o) => !VOID_STATUSES.includes(o.status));
    return {
        date, events,
        /** Of the orders added that day, without those cancelled or returned since. */
        order_value: [...new Set(valid.map((o) => o.currency))].sort().map((currency) => ({ currency, amount: addMoney(currency, ...valid.filter((o) => o.currency === currency).map((o) => o.total_amount)) })),
        received: received.map((r) => ({ ...r, amount: roundMoney(r.amount, r.currency) })),
        pending: { incomplete, to_customise, to_pack, waiting_stock, to_ship, to_pickup, on_the_way, delayed },
        outstanding: open.filter((m) => m.outstanding > 0).map((m) => ({ currency: m.currency, amount: roundMoney(m.outstanding, m.currency) })),
    };
};
