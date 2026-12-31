import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, line, mustMove, newCustomer, newOrder, newProduct, ok, PASSWORD, signIn, start, stop } from './oms-helpers.js';
import OmsOrder from '../modules/oms/models/OmsOrder.js';
import OmsPayment from '../modules/oms/models/OmsPayment.js';

let admin: string;
before(async () => { await start(); admin = (await signIn('admin')).token; });
after(stop);

test('the day summary counts what happened on that day and what is still waiting', async () => {
    const p = await newProduct(admin, { initial_stock: 100 });
    const pay = (amount: number, method = 'upi') => ({ payments: [{ amount, method }] });
    const courier = (await ok('GET', '/couriers', admin))[0]._id;
    const a = await newOrder(admin, [line(p.variant, 1, 500)], { ...pay(500), shipping_charged: 0 });
    const b = await newOrder(admin, [line(p.variant, 1, 300)], pay(100, 'cash'));
    const c = await newOrder(admin, [line(p.variant, 1, 200)]);
    const old = await newOrder(admin, [line(p.variant, 1, 50)], pay(50));
    await mustMove(admin, a._id, 'packing');
    await mustMove(admin, a._id, 'packed');
    await mustMove(admin, a._id, 'shipped', { shipping: { courier, tracking_id: 'T1', actual_expense: 40 } });
    await mustMove(admin, b._id, 'packing');
    await mustMove(admin, b._id, 'packed');
    await mustMove(admin, b._id, 'packing', { override: true, remarks: 'Wrong box' });
    await mustMove(admin, b._id, 'packed');
    await mustMove(admin, c._id, 'cancelled', { remarks: 'Changed their mind' });
    const before = new Date(Date.now() - 2 * 86_400_000);
    await OmsOrder.updateOne({ _id: old._id }, { $set: { 'status_history.0.at': before } });
    await OmsPayment.updateOne({ order: old._id }, { $set: { paid_at: before } });
    await ok('POST', '/order-drafts', admin, { name: 'Later', form: {} });

    const d = await ok('GET', '/day-summary', admin);
    const count = (day: any) => Object.fromEntries(Object.entries(day.events).map(([k, v]) => [k, (v as unknown[]).length]));
    assert.deepEqual(count(d), { added: 3, packed: 2, shipped: 1, delivered: 0, picked_up: 0, cancelled: 1, returned: 0 });
    assert.deepEqual(d.order_value, [{ currency: 'INR', amount: 800 }]);
    assert.deepEqual(d.received.map((r: any) => [r.method, r.amount, r.payments]), [['upi', 500, 1], ['cash', 100, 1]]);
    assert.deepEqual(d.outstanding, [{ currency: 'INR', amount: 200 }]);
    assert.deepEqual(d.pending, { incomplete: 1, to_customise: 0, to_pack: 1, waiting_stock: 0, to_ship: 1, to_pickup: 0, on_the_way: 1, delayed: 0 });
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(before);
    const past = await ok('GET', `/day-summary?date=${day}`, admin);
    assert.equal(past.events.added[0].order_number, old.order_number);
    assert.deepEqual(past.received.map((r: any) => r.amount), [50]);
    assert.equal((await call('GET', '/day-summary?date=soon', admin)).status, 422);
    assert.equal((await call('GET', '/day-summary', (await signIn('order_manager')).token)).status, 403);
});

test('an all-rounder can use exactly what the admin chose', async () => {
    const { roles } = await ok('GET', '/users/roles', admin);
    assert.deepEqual(roles.filter((r: any) => r.per_person).map((r: any) => [r.key, r.permissions]), [['all_rounder', []]]);
    assert.equal((await call('PUT', '/users/roles/all_rounder', admin, { permissions: ['orders.view'] })).status, 400);
    const made = await ok('POST', '/users', admin, { name: 'Anu', email: 'anu@example.com', role: 'all_rounder', password: PASSWORD, granted_permissions: ['orders.view', 'orders.pack', 'customers.view'] });
    assert.deepEqual([...made.permissions].sort(), ['customers.view', 'orders.pack', 'orders.view']);
    const anu = await signIn('all_rounder', { granted_permissions: ['customers.view', 'customers.manage'] });
    await newCustomer(anu.token);
    for (const path of ['/orders', '/dashboard', '/payments', '/users', '/day-summary']) assert.equal((await call('GET', path, anu.token)).status, 403, path);
});
