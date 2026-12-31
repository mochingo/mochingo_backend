import type { Request, Response } from 'express';
import { sendSuccess } from '../../../utils/response.util.js';
import { draftService } from '../services/draft.service.js';
import { sameOrders } from '../services/same-order.service.js';
import { orderDeleteService } from '../services/order-delete.service.js';
import { orderService } from '../services/order.service.js';
import { labelService } from '../services/label.service.js';
import { paymentService } from '../services/payment.service.js';
import { courierService, shippingService } from '../services/shipping.service.js';
import { actorOf } from '../types/index.js';
import { bodyOf, queryOf } from '../validators/validate.js';

export const orderController = {
    remove: async (req: Request, res: Response) => {
        const done = await orderDeleteService.remove(actorOf(req), req.params.id, bodyOf(req));
        return sendSuccess(res, done, done.deleted ? 'Order deleted' : 'An admin has to approve this first');
    },
    refuseDelete: async (req: Request, res: Response) => sendSuccess(res, await orderDeleteService.refuse(actorOf(req), req.params.id, bodyOf<{ note: string }>(req).note), 'Order kept'),
    withdrawDelete: async (req: Request, res: Response) => sendSuccess(res, await orderDeleteService.withdraw(actorOf(req), req.params.id), 'Request taken back'),
    list: async (req: Request, res: Response) => sendSuccess(res, await orderService.list(actorOf(req), queryOf(req))),
    get: async (req: Request, res: Response) => sendSuccess(res, await orderService.get(actorOf(req), req.params.id)),
    create: async (req: Request, res: Response) => sendSuccess(res, await orderService.create(actorOf(req), bodyOf(req)), 'Order created', 201),
    update: async (req: Request, res: Response) => sendSuccess(res, await orderService.update(actorOf(req), req.params.id, bodyOf(req)), 'Order updated'),
    changeStatus: async (req: Request, res: Response) => sendSuccess(res, await orderService.changeStatus(actorOf(req), req.params.id, bodyOf(req)), 'Status updated'),
    assign: async (req: Request, res: Response) => sendSuccess(res, await orderService.assign(actorOf(req), req.params.id, bodyOf(req).user), 'Order assigned'),
    packItem: async (req: Request, res: Response) => sendSuccess(res, await orderService.packItem(actorOf(req), req.params.id, req.params.itemId, bodyOf(req)), 'Packing updated'),
    addPackingNote: async (req: Request, res: Response) => sendSuccess(res, await orderService.addPackingNote(actorOf(req), req.params.id, bodyOf(req).text), 'Note added', 201),
    inspect: async (req: Request, res: Response) => sendSuccess(res, await orderService.inspect(actorOf(req), req.params.id, bodyOf(req)), 'Inspection saved'),
};

export const draftController = {
    list: async (req: Request, res: Response) => sendSuccess(res, await draftService.list(actorOf(req))),
    get: async (req: Request, res: Response) => sendSuccess(res, await draftService.get(actorOf(req), req.params.id)),
    create: async (req: Request, res: Response) => sendSuccess(res, await draftService.create(actorOf(req), bodyOf(req)), 'Saved for later', 201),
    update: async (req: Request, res: Response) => sendSuccess(res, await draftService.update(actorOf(req), req.params.id, bodyOf(req)), 'Saved for later'),
    remove: async (req: Request, res: Response) => sendSuccess(res, await draftService.remove(actorOf(req), req.params.id), 'Unfinished order deleted'),
    same: async (req: Request, res: Response) => sendSuccess(res, await sameOrders(actorOf(req), queryOf(req))),
};

export const labelController = {
    queue: async (req: Request, res: Response) => sendSuccess(res, await labelService.queue(actorOf(req))),
    setQueued: async (req: Request, res: Response) => sendSuccess(res, await labelService.setQueued(actorOf(req), bodyOf(req).orders, bodyOf(req).queued), 'Print queue updated'),
    queuePacked: async (req: Request, res: Response) => sendSuccess(res, await labelService.queuePacked(actorOf(req)), 'Print queue updated'),
    printed: async (req: Request, res: Response) => sendSuccess(res, await labelService.printed(actorOf(req), bodyOf(req).orders), 'Marked as printed'),
};

export const paymentController = {
    list: async (req: Request, res: Response) => sendSuccess(res, await paymentService.list(queryOf(req))),
    add: async (req: Request, res: Response) => {
        await orderService.assertVisible(actorOf(req), bodyOf(req).order);
        sendSuccess(res, await paymentService.add(actorOf(req), bodyOf(req)), 'Payment recorded', 201);
    },
    reverse: async (req: Request, res: Response) => sendSuccess(res, await paymentService.reverse(actorOf(req), req.params.id, bodyOf(req).reason), 'Payment reversed'),
    correct: async (req: Request, res: Response) => sendSuccess(res, await paymentService.correct(actorOf(req), req.params.id, bodyOf(req)), 'Payment corrected'),
};

export const shippingController = {
    list: async (req: Request, res: Response) => sendSuccess(res, await shippingService.list(actorOf(req), queryOf(req))),
    update: async (req: Request, res: Response) => sendSuccess(res, await shippingService.update(actorOf(req), req.params.id, bodyOf(req)), 'Shipping updated'),
    setExpense: async (req: Request, res: Response) => sendSuccess(res, await shippingService.setExpense(actorOf(req), req.params.id, bodyOf(req).actual_expense), 'Courier expense saved'),
    couriers: async (_req: Request, res: Response) => sendSuccess(res, await courierService.list()),
    createCourier: async (req: Request, res: Response) => sendSuccess(res, await courierService.create(actorOf(req), bodyOf(req)), 'Courier added', 201),
    updateCourier: async (req: Request, res: Response) => sendSuccess(res, await courierService.update(actorOf(req), req.params.id, bodyOf(req)), 'Courier updated'),
};
