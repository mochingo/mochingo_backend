import type { OrderStatus } from '../constants/order.constants.js';

/**
 * What the outside world may want to know about. Services publish these after the data is saved; integrations subscribe.
 * A future WhatsApp, payment-notice or courier integration therefore never touches order logic, and to change an order it
 * calls the same services the API uses.
 */
export interface OmsEvents {
    'order.created': { order_id: string; order_number: string };
    'order.status_changed': { order_id: string; order_number: string; from: OrderStatus; to: OrderStatus };
    'payment.recorded': { order_id: string; order_number: string; payment_id: string };
    'shipping.updated': { order_id: string; order_number: string };
}
type Handler<K extends keyof OmsEvents> = (payload: OmsEvents[K]) => Promise<void> | void;

const handlers = new Map<keyof OmsEvents, Handler<any>[]>();

export const onOmsEvent = <K extends keyof OmsEvents>(event: K, handler: Handler<K>): void => {
    handlers.set(event, [...(handlers.get(event) ?? []), handler]);
};

/** Never throws and never delays the caller: a failing integration must not break an order. */
export const publish = <K extends keyof OmsEvents>(event: K, payload: OmsEvents[K]): void => {
    for (const handler of handlers.get(event) ?? []) {
        void Promise.resolve()
            .then(() => handler(payload))
            .catch((err) => console.error(`OMS integration failed on ${event}:`, err?.message ?? err));
    }
};
