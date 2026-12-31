import type { Permission } from '../constants/permissions.js';
import { orderRepository } from '../repositories/order.repository.js';
import type { Actor } from '../types/index.js';
import { conflict } from '../utils/oms-error.js';
import { activityService } from './activity.service.js';
import { visibleTo } from './order-rules.js';

/** Whoever packs or ships also prints the address. One of these is enough. */
export const LABEL_PERMISSIONS: Permission[] = ['orders.pack', 'orders.update_status', 'shipping.update'];

const LIMIT = 200;
/** A cancelled order, or one the customer picks up, drops out of the queue by itself. */
const SENDABLE = { status: { $nin: ['cancelled', 'returned'] }, pickup: { $ne: true } };
export const IN_PRINT_QUEUE = { 'label.queued_at': { $ne: null }, ...SENDABLE };
const PACKED_UNPRINTED = { status: 'packed', pickup: { $ne: true }, 'label.queued_at': null, 'label.printed_at': null };

/** The browser prints. The server only keeps the queue, so an address added on a phone is there on the computer with the printer. */
export const labelService = {
    async queue(actor: Actor) {
        const scope = visibleTo(actor);
        const [items, total, packed] = await Promise.all([
            orderRepository.labels({ $and: [scope, IN_PRINT_QUEUE] }, LIMIT),
            orderRepository.count({ $and: [scope, IN_PRINT_QUEUE] }),
            orderRepository.count({ $and: [scope, PACKED_UNPRINTED] }),
        ]);
        return { items, total, packed_unprinted: packed };
    },

    /** Adding twice changes nothing: the order keeps its place in the queue. */
    async setQueued(actor: Actor, orders: string[], queued: boolean) {
        const mine = { $and: [{ _id: { $in: orders } }, visibleTo(actor)] };
        if (!queued) return { changed: await orderRepository.setLabel({ $and: [mine, { 'label.queued_at': { $ne: null } }] }, { $set: { 'label.queued_at': null } }) };
        if ((await orderRepository.count({ $and: [mine, SENDABLE] })) < orders.length) throw conflict('Cancelled, returned and pickup orders cannot be added to the print queue');
        return { changed: await orderRepository.setLabel({ $and: [mine, { 'label.queued_at': null }] }, { $set: { 'label.queued_at': new Date(), 'label.queued_by_name': actor.name } }) };
    },

    /** Every packed order whose address was never printed. */
    async queuePacked(actor: Actor) {
        return { changed: await orderRepository.setLabel({ $and: [visibleTo(actor), PACKED_UNPRINTED] }, { $set: { 'label.queued_at': new Date(), 'label.queued_by_name': actor.name } }) };
    },

    /** Called after somebody confirmed that the paper came out. */
    async printed(actor: Actor, orders: string[]) {
        const filter = { $and: [{ _id: { $in: orders } }, visibleTo(actor)] };
        const found = await orderRepository.labels(filter, LIMIT);
        const changed = await orderRepository.setLabel(filter, {
            $set: { 'label.queued_at': null, 'label.printed_at': new Date(), 'label.printed_by_name': actor.name }, $inc: { 'label.prints': 1 },
        });
        for (const o of found) await activityService.log(actor, 'order.label_printed', { type: 'order', id: o._id, label: o.order_number }, {});
        return { changed };
    },
};
