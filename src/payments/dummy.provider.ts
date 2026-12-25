import crypto from 'crypto';
import { dummyCardPaymentsEnabled } from '../config/card-studio.config.js';
import { env } from '../config/env.js';
import { CheckoutOrder, CheckoutSession, PaymentEvent, PaymentOutcome, PaymentProvider } from './payment-provider.js';

/**
 * DEVELOPMENT AND TESTING ONLY. Lets a developer pretend to pay: success, failure or cancellation.
 * It is disabled everywhere except when NODE_ENV is "development" or "test" (see dummyCardPaymentsEnabled).
 *
 * It still goes through the same checks a real gateway would: the result must carry a signature that only
 * this server can produce for this exact order and amount, so the "verify the payment on the backend" code
 * path is exercised in development too.
 */

const OUTCOMES: PaymentOutcome[] = ['paid', 'failed', 'cancelled'];

const sign = (orderId: string, amount: number, providerRef: string): string =>
    crypto
        .createHmac('sha256', `card-dummy-pay:${env.jwtSecret}`)
        .update(`${orderId}|${amount.toFixed(2)}|${providerRef}`)
        .digest('hex');

export const dummyProvider: PaymentProvider = {
    name: 'dummy',

    isEnabled: dummyCardPaymentsEnabled,

    async createCheckout(order: CheckoutOrder): Promise<CheckoutSession> {
        const provider_ref = `dummy_${order.order_no}_${crypto.randomBytes(4).toString('hex')}`;
        return {
            provider: 'dummy',
            provider_ref,
            client: { type: 'dummy', signature: sign(order.id, order.amount, provider_ref) },
        };
    },

    verifyEvent({ order, payload }): PaymentEvent {
        const body = (payload ?? {}) as { outcome?: unknown; signature?: unknown };
        const outcome = body.outcome === 'success' ? 'paid' : (body.outcome as PaymentOutcome);
        if (!OUTCOMES.includes(outcome)) throw new Error('Unknown payment result.');
        if (!order.provider_ref) throw new Error('This order has no checkout to pay.');

        const expected = sign(order.id, order.amount, order.provider_ref);
        const given = typeof body.signature === 'string' ? body.signature : '';
        const ok = given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
        if (!ok) throw new Error('Payment could not be verified.');

        return {
            provider: 'dummy',
            order_id: order.id,
            outcome,
            // A paid reference is single-use, so a paid result gets a fresh one; failures and cancellations are not.
            provider_ref: outcome === 'paid' ? `${order.provider_ref}_paid` : `${order.provider_ref}_${outcome}_${Date.now()}`,
            amount: order.amount,
            mode: 'dummy',
            reason: outcome === 'failed' ? 'Simulated payment failure' : outcome === 'cancelled' ? 'Cancelled by the customer' : undefined,
        };
    },
};
