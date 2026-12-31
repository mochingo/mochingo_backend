import type { ClientSession } from 'mongoose';
import type { PaymentMethod } from '../constants/order.constants.js';
import type { OrderDoc } from '../models/OmsOrder.js';
import type { IOmsPayment } from '../models/OmsPayment.js';
import { VOID_STATUSES } from '../constants/order.constants.js';
import { publish } from '../integrations/events.js';
import { paymentRepository } from '../repositories/payment.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import type { Actor } from '../types/index.js';
import { dateRange } from '../utils/dates.js';
import { addMoney, paymentState, roundMoney, toMinor } from '../utils/money.js';
import { conflict, notFound, onField } from '../utils/oms-error.js';
import { containsRegex, parseSort, toPage, type PageQuery } from '../utils/query.js';
import { activityService } from './activity.service.js';
import { withOrder } from './order-lock.js';
import { pastDay } from './order-rules.js';
import { settingsService } from './settings.service.js';

export interface PaymentInput {
    amount: number;
    method: PaymentMethod;
    paid_at?: string;
    reference?: string;
    notes?: string;
    received_by?: string;
}

/** Recomputes paid, balance and status from the payment records themselves. Never adds to a running total. */
export const refreshPayments = async (order: OrderDoc, session?: ClientSession) => {
    const payments = await paymentRepository.forOrder(order._id, session);
    order.amount_paid = addMoney(order.currency, ...payments.filter((p) => p.status === 'successful').map((p) => p.amount));
    Object.assign(order, paymentState(order.currency, order.total_amount, order.amount_paid));
};

export const assertWithinBalance = (allowOver: boolean, currency: string, balance: number, amount: number) => {
    if (!allowOver && toMinor(amount, currency) > toMinor(balance, currency)) {
        throw conflict(`The payment is higher than the open balance of ${currency} ${balance}. An admin can allow overpayments in Settings.`, { field: 'amount', code: 'OVERPAYMENT', balance });
    }
};

/** Checks everything about a payment that can be checked before anything is written. */
export const preparePayment = async (actor: Actor, currency: string, input: PaymentInput) => {
    const amount = roundMoney(input.amount, currency);
    if (amount <= 0) throw onField('amount', 'The payment amount must be more than zero');
    const receiver = input.received_by && input.received_by !== actor.id ? await userRepository.findById(input.received_by) : null;
    if (input.received_by && input.received_by !== actor.id && !receiver?.is_active) throw onField('received_by', 'Choose an active employee as the receiver');
    const { timezone } = await settingsService.get();
    return {
        amount, currency, method: input.method, paid_at: pastDay(input.paid_at, timezone, 'The payment date', 'paid_at'),
        reference: input.reference ?? '', notes: input.notes ?? '',
        received_by: (receiver?._id ?? actor.id) as any, received_by_name: receiver?.name ?? actor.name, recorded_by: actor.id as any,
    };
};

export const insertPayment = async (
    order: OrderDoc, actor: Actor, data: Awaited<ReturnType<typeof preparePayment>>,
    extra: Partial<IOmsPayment> = {}, session?: ClientSession
) =>
    paymentRepository.create({
        ...data, ...extra, order: order._id, order_number: order.order_number, customer: order.customer, customer_name: order.customer_snapshot.name,
    }, session);

const logEntry = (p: IOmsPayment) => ({ payment_id: String(p._id), amount: p.amount, currency: p.currency, method: p.method, reference: p.reference });
const orderEntity = (o: OrderDoc) => ({ type: 'order', id: o._id, label: o.order_number });

export const paymentService = {
    async list(q: PageQuery & { search?: string; from?: string; to?: string; method?: string; status?: string; currency?: string; sort?: string }) {
        const { timezone } = await settingsService.get();
        const filter: Record<string, unknown> = {};
        const range = dateRange(q.from, q.to, timezone);
        if (range) filter.paid_at = range;
        if (q.method) filter.method = q.method;
        if (q.status) filter.status = q.status;
        if (q.currency) filter.currency = q.currency;
        if (q.search?.trim()) {
            const rx = containsRegex(q.search);
            filter.$or = [{ order_number: rx }, { customer_name: rx }, { reference: rx }, { received_by_name: rx }];
        }
        const { items, total, totals } = await paymentRepository.list(filter, parseSort(q.sort, { paid_at: 'paid_at', amount: 'amount' }, '-paid_at'), q);
        return { ...toPage(items, total, q), totals: totals.map((t) => ({ ...t, amount: roundMoney(t.amount, t.currency) })) };
    },

    async add(actor: Actor, input: PaymentInput & { order: string; request_id?: string }) {
        const { allow_overpayment } = await settingsService.get();
        const result = await withOrder(input.order, async (order, session) => {
            if (input.request_id) {
                const done = await paymentRepository.findByRequestId(input.request_id);
                if (done) return { payment: done, order, repeated: true };
            }
            if (VOID_STATUSES.includes(order.status)) throw conflict('Payments cannot be added to a cancelled or returned order');
            const data = await preparePayment(actor, order.currency, input);
            assertWithinBalance(allow_overpayment, order.currency, order.balance, data.amount);
            const payment = await insertPayment(order, actor, data, { request_id: input.request_id }, session);
            await refreshPayments(order, session);
            await order.save();
            await activityService.log(actor, 'payment.recorded', orderEntity(order), logEntry(payment), session);
            return { payment, order, repeated: false };
        });
        if (!result.repeated) publish('payment.recorded', { order_id: input.order, order_number: result.order.order_number, payment_id: String(result.payment._id) });
        return result.payment;
    },

    async reverse(actor: Actor, id: string, reason: string) {
        const found = await paymentRepository.findById(id);
        if (!found) throw notFound('Payment');
        return withOrder(String(found.order), async (order, session) => {
            const reversed = await paymentRepository.reverse(id, reversal(actor, reason), session);
            if (!reversed) throw conflict('This payment has already been reversed');
            await refreshPayments(order, session);
            await order.save();
            await activityService.log(actor, 'payment.reversed', orderEntity(order), { ...logEntry(reversed), reason }, session);
            return reversed;
        });
    },

    /** Reverses the wrong entry and adds the right one. Both stay visible and are linked. */
    async correct(actor: Actor, id: string, input: Partial<PaymentInput> & { reason: string }) {
        const found = await paymentRepository.findById(id);
        if (!found) throw notFound('Payment');
        const { allow_overpayment, timezone } = await settingsService.get();
        const { reason, ...changes } = input;
        return withOrder(String(found.order), async (order, session) => {
            const data = await preparePayment(actor, order.currency, {
                amount: found.amount, method: found.method, reference: found.reference, notes: found.notes, received_by: undefined, ...changes,
                paid_at: changes.paid_at ?? new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(found.paid_at),
            });
            if (!changes.paid_at) data.paid_at = found.paid_at;
            if (!changes.received_by) Object.assign(data, { received_by: found.received_by, received_by_name: found.received_by_name });
            assertWithinBalance(allow_overpayment, order.currency, addMoney(order.currency, order.balance, found.amount), data.amount);
            const reversed = await paymentRepository.reverse(id, reversal(actor, reason), session);
            if (!reversed) throw conflict('This payment has already been reversed');
            let replacement: IOmsPayment;
            try {
                replacement = await insertPayment(order, actor, data, { corrects: found._id }, session);
            } catch (err) {
                if (!session) await paymentRepository.undoReverse(id);
                throw err;
            }
            await refreshPayments(order, session);
            await order.save();
            await activityService.log(actor, 'payment.corrected', orderEntity(order), { from: logEntry(reversed), to: logEntry(replacement), reason }, session);
            return replacement;
        });
    },
};
const reversal = (actor: Actor, reason: string): Partial<IOmsPayment> => ({
    reversed_at: new Date(), reversed_by: actor.id as any, reversed_by_name: actor.name, reversal_reason: reason,
});
