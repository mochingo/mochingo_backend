import { start, stop, call, ok, signIn, newProduct, newOrder, line, mustMove } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import OmsOrder from '../modules/oms/models/OmsOrder.js';

const DAY = 86_400_000;
let admin = '';
let variant = '';
before(async () => {
    await start();
    admin = (await signIn('admin')).token;
    variant = (await newProduct(admin, { initial_stock: 100 })).variant;
});
after(stop);

/** Pretends the last status change was this many days ago. */
const age = async (id: string, days: number, set: Record<string, unknown> = {}) => {
    const order = (await OmsOrder.findById(id).lean())!;
    await OmsOrder.collection.updateOne({ _id: order._id as any }, { $set: { [`status_history.${order.status_history.length - 1}.at`]: new Date(Date.now() - days * DAY), ...set } });
};
const delayed = async (token = admin) => {
    const list = await ok('GET', '/orders?queue=delayed', token);
    const notice = (await ok('GET', '/notifications', token)).find((n: any) => n.key === 'delayed');
    assert.equal(notice?.count ?? 0, list.total, 'the bell and the list agree');
    for (const o of list.items) assert.equal((await ok('GET', `/orders/${o._id}`, token)).delayed_days, o.delayed_days);
    return Object.fromEntries(list.items.map((o: any) => [o._id, o.delayed_days])) as Record<string, number>;
};

test('an order without a status change for 3 days is delayed until its status changes', async () => {
    const old = await newOrder(admin, [line(variant)]);
    const fresh = await newOrder(admin, [line(variant)]);
    await age(old._id, 3.1);
    await age(fresh._id, 2.9);
    assert.deepEqual(await delayed(), { [old._id]: 3 });
    const all = await ok('GET', '/orders', admin);
    assert.equal(all.items.find((o: any) => o._id === fresh._id).delayed_days, null);
    assert.equal('status_history' in all.items[0], false);

    // Editing is not progress.
    await ok('PATCH', `/orders/${old._id}`, admin, { internal_notes: 'Called the customer' });
    assert.deepEqual(await delayed(), { [old._id]: 3 });
    await mustMove(admin, old._id, 'packing');
    assert.deepEqual(await delayed(), {});
    await age(old._id, 5);
    assert.deepEqual(await delayed(), { [old._id]: 5 });
    await mustMove(admin, old._id, 'cancelled', { remarks: 'Not needed' });
    await age(old._id, 9);
    assert.deepEqual(await delayed(), {});
});

test('a parcel is given until its expected delivery date', async () => {
    const o = await newOrder(admin, [line(variant)]);
    await age(o._id, 6, { status: 'shipped', 'shipping.expected_delivery_at': new Date(Date.now() + DAY) });
    assert.deepEqual(await delayed(), {});
    await age(o._id, 6, { 'shipping.expected_delivery_at': new Date(Date.now() - DAY / 2) });
    assert.deepEqual(await delayed(), {}, 'the day itself is not over');
    await age(o._id, 6, { 'shipping.expected_delivery_at': new Date(Date.now() - 1.1 * DAY) });
    assert.deepEqual(await delayed(), { [o._id]: 6 });
    await age(o._id, 6, { 'shipping.expected_delivery_at': null });
    assert.deepEqual(await delayed(), { [o._id]: 6 });
    await age(o._id, 6, { status: 'delivered' });
    assert.deepEqual(await delayed(), {});
});

test('the limit is a setting, and nobody is told about orders they cannot see', async () => {
    const o = await newOrder(admin, [line(variant)]);
    await age(o._id, 4);
    const packer = await signIn('packing_staff');
    assert.deepEqual(await delayed(packer.token), { [o._id]: 4 });
    const other = await signIn('packing_staff');
    await OmsOrder.updateOne({ _id: o._id }, { assigned_to: other.id });
    assert.deepEqual(await delayed(packer.token), {});

    assert.equal((await ok('GET', '/settings', admin)).delayed_after_days, 3);
    await ok('PATCH', '/settings', admin, { delayed_after_days: 5 });
    assert.deepEqual(await delayed(), {});
    await ok('PATCH', '/settings', admin, { delayed_after_days: 0 });
    await age(o._id, 40);
    assert.deepEqual(await delayed(), {});
    assert.equal((await call('PATCH', '/settings', admin, { delayed_after_days: 61 })).status, 422);
});
