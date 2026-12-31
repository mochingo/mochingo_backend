import crypto from 'crypto';
import type { ClientSession } from 'mongoose';
import type { OrderDoc } from '../models/OmsOrder.js';
import { orderRepository } from '../repositories/order.repository.js';
import { runAtomic } from '../utils/atomic.js';
import { conflict, notFound } from '../utils/oms-error.js';
import { orderStock } from './inventory.service.js';

const LEASE_MS = 30_000;
const WAIT_MS = 5_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Every change to an existing order goes through here. Changes to one order run one after another (also across several
 * server processes), so two employees cannot pack it twice or both take its last open balance. The lease expires by itself
 * if a server dies, and the order's version check rejects a holder that came back too late.
 */
export const withOrder = async <T>(orderId: string, work: (order: OrderDoc, session?: ClientSession) => Promise<T>): Promise<T> => {
    const lockId = crypto.randomUUID();
    const deadline = Date.now() + WAIT_MS;
    while (!(await orderRepository.acquireLock(orderId, lockId, new Date(Date.now() + LEASE_MS)))) {
        if (!(await orderRepository.exists(orderId))) throw notFound('Order');
        if (Date.now() > deadline) throw conflict('Someone else is updating this order. Please try again in a moment.');
        await sleep(60 + Math.random() * 60);
    }
    try {
        const current = await orderRepository.findDoc(orderId);
        if (current?.stock_task) await orderStock.recover(current);
        return await runAtomic(async (session) => {
            const order = await orderRepository.findDoc(orderId, session);
            if (!order) throw notFound('Order');
            return work(order, session);
        });
    } finally {
        await orderRepository.releaseLock(orderId, lockId).catch((err) => console.error('OMS: could not release an order lock:', err?.message));
    }
};
