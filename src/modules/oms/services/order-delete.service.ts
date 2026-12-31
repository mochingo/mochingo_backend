import type { OrderDoc } from '../models/OmsOrder.js';
import { orderRepository } from '../repositories/order.repository.js';
import { paymentRepository } from '../repositories/payment.repository.js';
import { can, type Actor } from '../types/index.js';
import { conflict, forbidden, onField } from '../utils/oms-error.js';
import { activityService } from './activity.service.js';
import { orderStock } from './inventory.service.js';
import { withOrder } from './order-lock.js';
import { orderService } from './order.service.js';

const entity = (o: OrderDoc) => ({ type: 'order', id: o._id, label: o.order_number });
const waiting = (o: OrderDoc) => o.delete_request?.status === 'waiting';

/** Moves the order and its payments out of everything that is listed or counted. The caller holds the order's lock. */
const erase = async (order: OrderDoc, actor: Actor, input: { reason: string; restock?: boolean }, session: Parameters<typeof orderStock.restore>[3]) => {
    const request = waiting(order) ? order.delete_request! : null;
    const reason = input.reason || request?.reason || '';
    const out = ['deducted', 'awaiting_inspection'].includes(order.stock_state) && orderStock.trackedLines(order).length > 0;
    if (out && input.restock === undefined) throw onField('restock', 'Say whether the goods go back into stock', 422, { code: 'RESTOCK_REQUIRED' });
    const payments = await paymentRepository.forOrder(order._id, session);
    const { lock: _l, ...copy } = order.toObject() as Record<string, any>;
    if (out && input.restock) await orderStock.restore(order, actor, { movement: 'cancel_restock', final_state: 'none', reason: `Order deleted. ${reason}`.trim() }, session);
    await orderRepository.archive({
        _id: order._id, order_number: order.order_number, order: copy, payments: payments as any, reason,
        requested_by_name: request?.by_name ?? '', deleted_by: actor.id as any, deleted_by_name: actor.name, deleted_at: new Date(),
    }, session);
    // The order goes last: without a transaction a crash before that leaves an order that can simply be deleted again.
    await paymentRepository.removeForOrder(order._id, session);
    await orderRepository.remove(order._id, session);
    await activityService.log(actor, 'order.deleted', entity(order), {
        customer: order.customer_snapshot.name, status: order.status, total_amount: order.total_amount, amount_paid: order.amount_paid, currency: order.currency,
        ...(reason ? { reason } : {}), ...(request ? { requested_by: request.by_name } : {}), ...(out ? { back_in_stock: input.restock } : {}),
    }, session);
};

export const orderDeleteService = {
    /** An admin deletes, also when somebody asked for it. Everybody else only asks. */
    async remove(actor: Actor, id: string, input: { reason: string; restock?: boolean }) {
        if (!can(actor, 'orders.create') && !can(actor, 'orders.edit') && !can(actor, 'orders.cancel')) throw forbidden('You do not have permission to delete orders');
        await orderService.assertVisible(actor, id);
        return withOrder(id, async (order, session) => {
            if (actor.role === 'admin') {
                await erase(order, actor, input, session);
                return { deleted: true };
            }
            if (input.reason.length < 3) throw onField('reason', 'Say why the order should be deleted', 422);
            if (waiting(order)) throw conflict(`${order.delete_request!.by_name} already asked an admin to delete this order`);
            order.delete_request = { status: 'waiting', reason: input.reason, by: actor.id as any, by_name: actor.name, at: new Date(), refused_by_name: '', note: '' };
            await order.save();
            await activityService.log(actor, 'order.delete_requested', entity(order), { reason: input.reason }, session);
            return { deleted: false };
        });
    },

    /** The admin keeps the order. */
    async refuse(actor: Actor, id: string, note: string) {
        await withOrder(id, async (order, session) => {
            if (!waiting(order)) throw conflict('Nobody is asking to delete this order any more');
            Object.assign(order.delete_request!, { status: 'refused', refused_by_name: actor.name, note });
            await order.save();
            await activityService.log(actor, 'order.delete_refused', entity(order), note ? { reason: note } : {}, session);
        });
        return orderService.get(actor, id);
    },

    /** Whoever asked changes their mind. */
    async withdraw(actor: Actor, id: string) {
        await orderService.assertVisible(actor, id);
        await withOrder(id, async (order, session) => {
            if (!waiting(order)) throw conflict('Nobody is asking to delete this order any more');
            if (String(order.delete_request!.by) !== actor.id) throw forbidden('Only the person who asked can take this back');
            order.delete_request = null;
            await order.save();
            await activityService.log(actor, 'order.delete_withdrawn', entity(order), {}, session);
        });
        return orderService.get(actor, id);
    },
};
