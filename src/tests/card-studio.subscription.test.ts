import './setup-env.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { CardTemplateOrder, CardTemplatePayment } from '../models/CardTemplateOrder.js';
import CardSubscriptionEvent from '../models/CardSubscriptionEvent.js';
import CardTemplateSubscription, { subscriptionStatus } from '../models/CardTemplateSubscription.js';
import { dummyCardPaymentsEnabled } from '../config/card-studio.config.js';
import {
    applyPeriod,
    extendPeriod,
} from '../services/card-subscription.service.js';
import { createOnlineOrder, payWithProvider, processPaymentEvent } from '../services/card-order.service.js';
import { dummyProvider } from '../payments/dummy.provider.js';
import { DAY, createUser, giveSubscription, setPrice, startTestServer, stopTestServer } from './helpers.js';

before(startTestServer);
after(stopTestServer);

const near = (a: Date, b: Date, toleranceMs = 5_000) => Math.abs(a.getTime() - b.getTime()) <= toleranceMs;

const buy = async (userId: string, key = 'breeze') => {
    const { order, checkout } = await createOnlineOrder(userId, key);
    return { orderId: order.id, signature: (checkout as any).signature as string, order };
};

describe('subscription status and period maths', () => {
    const now = new Date('2026-06-01T00:00:00Z');
    const day = (n: number) => new Date(now.getTime() + n * DAY);

    it('derives active, scheduled, expired and revoked from the dates', () => {
        assert.equal(subscriptionStatus({ starts_at: day(-1), expires_at: day(1) }, now), 'active');
        assert.equal(subscriptionStatus({ starts_at: day(1), expires_at: day(30) }, now), 'scheduled');
        assert.equal(subscriptionStatus({ starts_at: day(-30), expires_at: day(-1) }, now), 'expired');
        assert.equal(subscriptionStatus({ starts_at: day(-30), expires_at: now }, now), 'expired', 'expires at the exact second');
        assert.equal(subscriptionStatus({ starts_at: day(-1), expires_at: day(30), revoked_at: day(-0.5) }, now), 'revoked');
    });

    it('starts a fresh term when there is no subscription or it has expired', () => {
        const fresh = extendPeriod(null, 365, now);
        assert.deepEqual([fresh.starts_at, fresh.expires_at], [now, day(365)]);
        const restarted = extendPeriod({ starts_at: day(-400), expires_at: day(-35) }, 365, now);
        assert.deepEqual([restarted.starts_at, restarted.expires_at], [now, day(365)]);
    });

    it('adds days to the current expiry when renewing early, so nothing is lost', () => {
        const early = extendPeriod({ starts_at: day(-300), expires_at: day(65) }, 365, now);
        assert.deepEqual([early.starts_at, early.expires_at], [day(-300), day(430)]);
        const scheduled = extendPeriod({ starts_at: day(10), expires_at: day(40) }, 30, now);
        assert.deepEqual([scheduled.starts_at, scheduled.expires_at], [day(10), day(70)]);
    });
});

describe('dummy payments are development/test only', () => {
    const saved = { env: process.env.NODE_ENV, flag: process.env.CARD_DUMMY_PAYMENTS };
    const restore = () => {
        process.env.NODE_ENV = saved.env;
        if (saved.flag === undefined) delete process.env.CARD_DUMMY_PAYMENTS;
        else process.env.CARD_DUMMY_PAYMENTS = saved.flag;
    };

    it('is on in test and development', () => {
        process.env.NODE_ENV = 'test';
        assert.equal(dummyCardPaymentsEnabled(), true);
        process.env.NODE_ENV = 'development';
        assert.equal(dummyCardPaymentsEnabled(), true);
        restore();
    });

    it('is off in production, staging, unset and unknown environments, even with the flag on', () => {
        process.env.CARD_DUMMY_PAYMENTS = 'true';
        for (const mode of ['production', 'staging', 'prod', '']) {
            process.env.NODE_ENV = mode;
            assert.equal(dummyCardPaymentsEnabled(), false, `NODE_ENV="${mode}" must disable dummy payments`);
        }
        delete process.env.NODE_ENV;
        assert.equal(dummyCardPaymentsEnabled(), false, 'unset NODE_ENV must disable dummy payments');
        restore();
    });

    it('can be switched off in development with CARD_DUMMY_PAYMENTS=false', () => {
        process.env.NODE_ENV = 'development';
        process.env.CARD_DUMMY_PAYMENTS = 'false';
        assert.equal(dummyCardPaymentsEnabled(), false);
        restore();
    });
});

describe('purchase and renewal', () => {
    it('a successful dummy payment activates a one-year subscription and records history', async () => {
        await setPrice('breeze', 999);
        const { id } = await createUser();
        const { orderId, signature, order } = await buy(id);
        assert.equal(order.kind, 'purchase');
        assert.equal(order.amount, 999);

        const paid = await payWithProvider(id, orderId, { outcome: 'success', signature });
        assert.equal(paid.status, 'paid');

        const sub = await CardTemplateSubscription.findOne({ user_id: id, template_key: 'breeze' });
        assert.ok(sub);
        assert.equal(subscriptionStatus(sub), 'active');
        assert.ok(near(sub.expires_at, new Date(Date.now() + 365 * DAY)));
        assert.equal(await CardSubscriptionEvent.countDocuments({ user_id: id, action: 'purchase' }), 1);
        assert.equal(await CardTemplatePayment.countDocuments({ order_id: orderId, status: 'paid' }), 1);
    });

    it('renewing early adds a year to the existing expiry', async () => {
        await setPrice('olive', 799);
        const { id } = await createUser();
        const existing = await giveSubscription(id, 'olive', -300, 65);

        const { orderId, signature, order } = await buy(id, 'olive');
        assert.equal(order.kind, 'renewal');
        await payWithProvider(id, orderId, { outcome: 'success', signature });

        const sub = await CardTemplateSubscription.findById(existing._id);
        assert.ok(near(sub!.expires_at, new Date(Date.now() + (65 + 365) * DAY)));
        assert.ok(near(sub!.starts_at, existing.starts_at), 'the original start is kept');
        assert.equal(await CardSubscriptionEvent.countDocuments({ user_id: id, action: 'renewal' }), 1);
    });

    it('renewing after expiry starts a new year from today', async () => {
        await setPrice('atlas', 599);
        const { id } = await createUser();
        await giveSubscription(id, 'atlas', -400, -35);
        const { orderId, signature } = await buy(id, 'atlas');
        await payWithProvider(id, orderId, { outcome: 'success', signature });
        const sub = await CardTemplateSubscription.findOne({ user_id: id, template_key: 'atlas' });
        assert.equal(subscriptionStatus(sub!), 'active');
        assert.ok(near(sub!.expires_at, new Date(Date.now() + 365 * DAY)));
        assert.ok(near(sub!.starts_at, new Date()), 'a fresh term starts now');
    });

    it('price changes after an order is created do not change that order', async () => {
        await setPrice('pulse', 500);
        const { id } = await createUser();
        const { orderId, signature } = await buy(id, 'pulse');
        await setPrice('pulse', 900);
        const paid = await payWithProvider(id, orderId, { outcome: 'success', signature });
        assert.equal(paid.amount, 500);
    });
});

describe('failed, cancelled and invalid payments never grant access', () => {
    it('a failed payment leaves the order open and grants nothing; a retry can then succeed', async () => {
        await setPrice('muse', 700);
        const { id } = await createUser();
        const { orderId, signature } = await buy(id, 'muse');

        const failed = await payWithProvider(id, orderId, { outcome: 'failed', signature });
        assert.equal(failed.status, 'pending');
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: id }), 0);
        assert.equal(await CardTemplatePayment.countDocuments({ order_id: orderId, status: 'failed' }), 1);

        const paid = await payWithProvider(id, orderId, { outcome: 'success', signature });
        assert.equal(paid.status, 'paid');
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: id }), 1);
    });

    it('a cancelled payment cancels the order, and it cannot be paid afterwards', async () => {
        await setPrice('paper', 700);
        const { id } = await createUser();
        const { orderId, signature } = await buy(id, 'paper');
        const cancelled = await payWithProvider(id, orderId, { outcome: 'cancelled', signature });
        assert.equal(cancelled.status, 'cancelled');
        await assert.rejects(() => payWithProvider(id, orderId, { outcome: 'success', signature }), /no longer be paid/);
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: id }), 0);
    });

    it('rejects a missing, wrong or another order\'s signature', async () => {
        await setPrice('nocturne', 700);
        const a = await createUser();
        const b = await createUser();
        const orderA = await buy(a.id, 'nocturne');
        const orderB = await buy(b.id, 'nocturne');

        await assert.rejects(() => payWithProvider(a.id, orderA.orderId, { outcome: 'success' }), /could not be verified/);
        await assert.rejects(() => payWithProvider(a.id, orderA.orderId, { outcome: 'success', signature: 'abc' }), /could not be verified/);
        await assert.rejects(() => payWithProvider(a.id, orderA.orderId, { outcome: 'success', signature: orderB.signature }), /could not be verified/);
        await assert.rejects(() => payWithProvider(a.id, orderA.orderId, { outcome: 'hacked', signature: orderA.signature }), /Unknown payment result/);
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: a.id }), 0);
    });

    it('a customer cannot pay (or see) another customer\'s order', async () => {
        const a = await createUser();
        const b = await createUser();
        const orderA = await buy(a.id, 'nocturne');
        await assert.rejects(() => payWithProvider(b.id, orderA.orderId, { outcome: 'success', signature: orderA.signature }), /Order not found/);
    });

    it('refuses a payment event whose amount does not match the order', async () => {
        const { id } = await createUser();
        const { orderId } = await buy(id, 'nocturne');
        await assert.rejects(
            () => processPaymentEvent({ provider: 'dummy', order_id: orderId, outcome: 'paid', provider_ref: 'x1', amount: 1 }),
            /amount paid does not match/
        );
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: id }), 0);
    });

    it('refuses an order that was left unpaid for too long', async () => {
        const { id } = await createUser();
        const { orderId, signature } = await buy(id, 'nocturne');
        await CardTemplateOrder.collection.updateOne({ _id: new mongoose.Types.ObjectId(orderId) }, { $set: { created_at: new Date(Date.now() - 60 * 60_000) } });
        await assert.rejects(() => payWithProvider(id, orderId, { outcome: 'success', signature }), /expired/);
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: id }), 0);
    });
});

describe('duplicate payments never extend a subscription twice', () => {
    it('five identical payment requests at the same moment extend it once', async () => {
        await setPrice('breeze', 999);
        const { id } = await createUser();
        const { orderId, signature } = await buy(id, 'breeze');

        const results = await Promise.allSettled(
            Array.from({ length: 5 }, () => payWithProvider(id, orderId, { outcome: 'success', signature }))
        );
        assert.ok(results.some((r) => r.status === 'fulfilled'));

        const sub = await CardTemplateSubscription.findOne({ user_id: id, template_key: 'breeze' });
        assert.ok(near(sub!.expires_at, new Date(Date.now() + 365 * DAY)), 'exactly one year, not two or more');
        assert.equal(await CardTemplatePayment.countDocuments({ order_id: orderId, status: 'paid' }), 1);
        assert.equal(await CardSubscriptionEvent.countDocuments({ order_id: orderId }), 1);
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: id }), 1);
    });

    it('replaying a paid order later changes nothing', async () => {
        const { id } = await createUser();
        const { orderId, signature } = await buy(id, 'breeze');
        await payWithProvider(id, orderId, { outcome: 'success', signature });
        const before = (await CardTemplateSubscription.findOne({ user_id: id }))!.expires_at.getTime();
        const again = await payWithProvider(id, orderId, { outcome: 'success', signature });
        assert.equal(again.status, 'paid');
        assert.equal((await CardTemplateSubscription.findOne({ user_id: id }))!.expires_at.getTime(), before);
    });

    it('a late "failed" notice cannot undo a paid order', async () => {
        const { id } = await createUser();
        const { orderId, signature } = await buy(id, 'breeze');
        await payWithProvider(id, orderId, { outcome: 'success', signature });
        const result = await payWithProvider(id, orderId, { outcome: 'failed', signature });
        assert.equal(result.status, 'paid');
    });

    it('one gateway payment reference cannot be used to pay two different orders', async () => {
        const a = await createUser();
        const b = await createUser();
        const orderA = await buy(a.id, 'breeze');
        const orderB = await buy(b.id, 'breeze');
        await processPaymentEvent({ provider: 'dummy', order_id: orderA.orderId, outcome: 'paid', provider_ref: 'shared-ref', amount: 999 });
        await assert.rejects(
            () => processPaymentEvent({ provider: 'dummy', order_id: orderB.orderId, outcome: 'paid', provider_ref: 'shared-ref', amount: 999 }),
            /already been used/
        );
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: b.id }), 0);
        assert.equal((await CardTemplateOrder.findById(orderB.orderId))!.status, 'pending');
    });

    it('two simultaneous changes to one subscription are both applied (no lost update)', async () => {
        const { id } = await createUser();
        await giveSubscription(id, 'olive', -10, 20);
        await Promise.all(
            [1, 2, 3].map(() =>
                applyPeriod(id, 'olive', (existing, now) => extendPeriod(existing, 10, now), { source: 'admin_grant' })
            )
        );
        const sub = await CardTemplateSubscription.findOne({ user_id: id, template_key: 'olive' });
        assert.ok(near(sub!.expires_at, new Date(Date.now() + 50 * DAY)), 'three +10 day changes on top of 20 days = 50');
    });
});

describe('the dummy provider', () => {
    it('answers "disabled" outside development and test', () => {
        const saved = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        assert.equal(dummyProvider.isEnabled(), false);
        process.env.NODE_ENV = saved;
    });
});
