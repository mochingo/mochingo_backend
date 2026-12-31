import { nextStatuses, ORDER_STATUSES, VOID_STATUSES, type OrderStatus } from '../constants/order.constants.js';
import type { IOmsOrder } from '../models/OmsOrder.js';
import { can, type Actor } from '../types/index.js';
import { startOfDay, today } from '../utils/dates.js';
import { OmsError, onField } from '../utils/oms-error.js';

/** Which orders an employee may see. Every order read (lists, details, files, dashboard, reports) goes through this. */
export const visibleTo = (actor: Actor): Record<string, unknown> => {
    if (can(actor, 'orders.view_all')) return {};
    const me = actor.id as any;
    // Every order starts with the person who took it. That alone does not keep it from the team; giving it to someone else does.
    const free = { $or: [{ assigned_to: null }, { $expr: { $eq: ['$assigned_to', '$created_by'] } }] };
    return {
        $or: [
            { assigned_to: me },
            { ...free, status: { $in: ['packing', 'packed'] } },
            { ...free, status: 'order_created', is_custom: false },
        ],
    };
};

/** Which unfinished orders an employee may see: their own, or all of them with every order. */
export const draftScope = (actor: Actor): Record<string, unknown> =>
    !can(actor, 'orders.create') || !can(actor, 'orders.view_amounts') ? { _id: null } : can(actor, 'orders.view_all') ? {} : { created_by: actor.id };

/** Work lists. A new order already counts for the team that has to pick it up next. */
export const QUEUES: Record<string, Record<string, unknown>> = {
    to_customise: { $or: [{ status: 'customising' }, { status: 'order_created', is_custom: true }] },
    to_pack: { $or: [{ status: 'packing' }, { status: 'order_created', is_custom: false }] },
    /** Also in `to_pack`: the rest still has to be packed once the goods are there. */
    waiting_stock: { status: 'packing', 'items.out_of_stock': true },
    to_ship: { status: 'packed', pickup: { $ne: true } },
    /** Packed and waiting at the office for the customer. */
    to_pickup: { status: 'packed', pickup: true },
    /** Somebody asked an admin to delete it. */
    to_delete: { 'delete_request.status': 'waiting' },
    open: { status: { $in: ['order_created', 'customising', 'packing', 'packed', 'shipped'] } },
    to_inspect: { stock_state: 'awaiting_inspection' },
};

const DAY = 86_400_000;
const IN_HAND: OrderStatus[] = ['order_created', 'customising', 'packing', 'packed'];
/**
 * Open orders nobody has moved on for `days` days. A parcel with an expected delivery date is given until the end of
 * that day. `delayedDays` below is the same rule for one order: keep them together.
 */
export const delayedFilter = (days: number, now = Date.now()): Record<string, unknown> =>
    days <= 0 ? { _id: null } : {
        $or: [
            { status: { $in: IN_HAND } },
            { status: 'shipped', 'shipping.expected_delivery_at': null },
            { status: 'shipped', 'shipping.expected_delivery_at': { $lte: new Date(now - DAY) } },
        ],
        $expr: { $lte: [{ $arrayElemAt: ['$status_history.at', -1] }, new Date(now - days * DAY)] },
    };
/** Full days since the last status change, or null when the order is not delayed. */
export const delayedDays = (order: Pick<IOmsOrder, 'status' | 'status_history' | 'shipping'>, days: number, now = Date.now()): number | null => {
    const since = order.status_history.at(-1)?.at.getTime();
    if (days <= 0 || since === undefined || since > now - days * DAY) return null;
    const expected = order.shipping.expected_delivery_at?.getTime();
    const open = IN_HAND.includes(order.status) || (order.status === 'shipped' && (!expected || expected <= now - DAY));
    return open ? Math.floor((now - since) / DAY) : null;
};

type Moving = Pick<IOmsOrder, 'status' | 'is_custom' | 'pickup'>;
const mayMove = (actor: Actor, order: Moving, to: OrderStatus): boolean => {
    switch (to) {
        case 'packing': return can(actor, 'orders.update_status') || (order.status === 'order_created' && can(actor, 'orders.pack'));
        case 'packed': return can(actor, 'orders.update_status') || can(actor, 'orders.pack');
        case 'shipped':
        case 'delivered': return can(actor, 'orders.update_status') || can(actor, 'shipping.update');
        case 'cancelled':
        case 'returned': return can(actor, 'orders.cancel');
        default: return can(actor, 'orders.update_status');
    }
};

/** What the screen may offer. The same functions decide when the change is made. */
export const allowedStatuses = (actor: Actor, order: Moving) => ({
    next: nextStatuses(order.status, order.is_custom, order.pickup).filter((s) => mayMove(actor, order, s)),
    override: can(actor, 'orders.override_status')
        ? ORDER_STATUSES.filter((s) => s !== order.status && !nextStatuses(order.status, order.is_custom, order.pickup).includes(s) && overridePossible(order, s))
        : [],
});

/** Even an admin cannot return goods that never left, or ship what the customer picks up. */
const overridePossible = (order: Moving, to: OrderStatus) => {
    if (to === 'returned') return ['shipped', 'delivered'].includes(order.status);
    if (to === 'shipped') return !order.pickup;
    if (to === 'customising') return order.is_custom;
    return true;
};

export const assertMayMove = (actor: Actor, order: Moving, to: OrderStatus, override: boolean) => {
    if (to === 'shipped' && order.pickup) throw new OmsError('The customer picks this order up. Change it to courier first.', 409, { code: 'INVALID_TRANSITION' });
    if (nextStatuses(order.status, order.is_custom, order.pickup).includes(to)) {
        if (!mayMove(actor, order, to)) throw new OmsError('You do not have permission to make this change', 403);
        return false;
    }
    if (!override || !can(actor, 'orders.override_status')) {
        throw new OmsError(`An order cannot go from "${order.status}" to "${to}"`, 409, { code: 'INVALID_TRANSITION' });
    }
    if (!overridePossible(order, to)) throw new OmsError(`This order cannot be set to "${to}"`, 409);
    return true;
};

export const itemsEditable = (o: Pick<IOmsOrder, 'status' | 'stock_state'>) =>
    ['order_created', 'customising', 'packing'].includes(o.status) && !['deducted', 'awaiting_inspection'].includes(o.stock_state);
export const detailsEditable = (o: Pick<IOmsOrder, 'status'>) => !['shipped', 'delivered', ...VOID_STATUSES].includes(o.status);
/** Sales person and source. They decide what somebody earns, so once the parcel is gone only an admin corrects them. */
export const salesEditable = (actor: Actor, o: Pick<IOmsOrder, 'status'>) => actor.role === 'admin' || (can(actor, 'orders.edit') && detailsEditable(o));

/** A day chosen by an employee. "Today" keeps the current time so events stay in order. Future days are refused. */
export const pastDay = (day: string | undefined, timeZone: string, what: string, field: string): Date => {
    const now = today(timeZone);
    if (!day || day === now) return new Date();
    if (day > now) throw onField(field, `${what} cannot be in the future`);
    return startOfDay(day, timeZone);
};
