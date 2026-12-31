import { start, stop, call, ok, signIn, newProduct, newOrder, line, mustMove } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import OmsOrder from '../modules/oms/models/OmsOrder.js';

let admin = '';
let variant = '';
before(async () => {
    await start();
    admin = (await signIn('admin')).token;
    variant = (await newProduct(admin, { initial_stock: 100 })).variant;
});
after(stop);

const queue = (token = admin) => ok('GET', '/labels', token);
const ids = async (token = admin) => (await queue(token)).items.map((o: any) => o._id);
const bell = async (token = admin) => (await ok('GET', '/notifications', token)).find((n: any) => n.key === 'labels')?.count ?? 0;

test('addresses wait in the queue until they are printed', async () => {
    const a = await newOrder(admin, [line(variant)]);
    const b = await newOrder(admin, [line(variant)]);
    await ok('POST', '/labels/queue', admin, { orders: [a._id], queued: true });
    await ok('POST', '/labels/queue', admin, { orders: [a._id, b._id], queued: true });
    const { items } = await queue();
    assert.deepEqual(items.map((o: any) => o._id), [a._id, b._id], 'first in, first out');
    assert.equal(items[0].delivery_address.city, 'Kochi');
    assert.equal('total_amount' in items[0], false);
    assert.equal(await bell(), 2);

    await ok('POST', '/labels/queue', admin, { orders: [b._id], queued: false });
    assert.deepEqual(await ids(), [a._id]);
    await ok('POST', '/labels/printed', admin, { orders: [a._id] });
    assert.deepEqual(await ids(), []);
    assert.equal(await bell(), 0);
    const order = await ok('GET', `/orders/${a._id}`, admin);
    assert.equal(order.label.prints, 1);
    assert.ok(order.label.printed_at);
    assert.ok(order.activity.some((l: any) => l.action === 'order.label_printed'));

    // A new address makes the printed label wrong; other edits do not.
    await ok('PATCH', `/orders/${a._id}`, admin, { internal_notes: 'x' });
    assert.ok((await ok('GET', `/orders/${a._id}`, admin)).label.printed_at);
    await ok('PATCH', `/orders/${a._id}`, admin, { delivery_address: { ...order.delivery_address, address: '99 New Road' } });
    assert.equal((await ok('GET', `/orders/${a._id}`, admin)).label.printed_at, null);
});

test('all packed orders can be added at once, also ones from before labels existed', async () => {
    const o = await newOrder(admin, [line(variant)]);
    await mustMove(admin, o._id, 'packing');
    await mustMove(admin, o._id, 'packed');
    await OmsOrder.collection.updateOne({ order_number: o.order_number }, { $unset: { label: '' } });
    assert.equal((await queue()).packed_unprinted, 1);
    assert.equal((await ok('POST', '/labels/queue-packed', admin)).changed, 1);
    assert.deepEqual(await ids(), [o._id]);
    assert.equal((await ok('POST', '/labels/queue-packed', admin)).changed, 0);
    await mustMove(admin, o._id, 'cancelled', { restock: true, remarks: 'Not needed' });
    assert.deepEqual(await ids(), []);
    assert.equal((await call('POST', '/labels/queue', admin, { orders: [o._id], queued: true })).status, 409);
});

test('only for orders the employee can see, and only for people who pack or ship', async () => {
    const o = await newOrder(admin, [line(variant)]);
    const packer = await signIn('packing_staff');
    const other = await signIn('packing_staff');
    await OmsOrder.updateOne({ _id: o._id }, { assigned_to: other.id });
    await ok('POST', '/labels/queue', other.token, { orders: [o._id], queued: true });
    assert.deepEqual(await ids(other.token), [o._id]);
    assert.deepEqual(await ids(packer.token), []);
    assert.equal((await call('POST', '/labels/queue', packer.token, { orders: [o._id], queued: true })).status, 409);
    assert.equal((await ok('POST', '/labels/printed', packer.token, { orders: [o._id] })).changed, 0);
    const viewer = await signIn('packing_staff', { revoked_permissions: ['orders.pack'] });
    assert.equal((await call('GET', '/labels', viewer.token)).status, 403);

    const settings = await ok('PATCH', '/settings', admin, { sender_address: 'Shop 4\nKochi 682001', sender_phone: '+91 98765 43210' });
    assert.equal(settings.sender_address, 'Shop 4\nKochi 682001');
});
