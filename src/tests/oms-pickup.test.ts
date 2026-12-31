import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, line, move, mustMove, newCustomer, newOrder, newProduct, ok, signIn, start, stockOf, stop } from './oms-helpers.js';

let admin: string;
before(async () => { await start(); admin = (await signIn('admin')).token; });
after(stop);

const visitor = (whatsapp: string, extra: object = {}) => ({ name: 'Walk In', whatsapp, country: 'IN', state: '', city: '', address: '', type: 'individual', ...extra });
const address = { country: 'IN', state: 'Kerala', city: 'Kochi', address: '1 Beach Road', postal_code: '682001' };

test('a customer who picks up needs no address, a parcel does', async () => {
    assert.equal((await call('POST', '/customers', admin, visitor('9876500001'))).status, 422);
    assert.equal((await call('POST', '/customers', admin, visitor('9876500001', { no_address: true, city: 'Kochi' }))).data.field, 'address');
    const c = await ok('POST', '/customers', admin, visitor('9876500001', { no_address: true }));
    const p = await newProduct(admin);
    const body = { customer: c._id, currency: 'INR', items: [line(p.variant)] };
    const refused = await call('POST', '/orders', admin, body);
    assert.deepEqual([refused.status, refused.data.field], [422, 'delivery_address.address']);
    const o = await newOrder(admin, [line(p.variant)], { customer: c._id, pickup: true });
    assert.equal(o.pickup, true);
    // To courier only with an address, and back again.
    assert.equal((await call('PATCH', `/orders/${o._id}`, admin, { pickup: false })).data.field, 'delivery_address.address');
    const sent = await ok('PATCH', `/orders/${o._id}`, admin, { pickup: false, delivery_address: address });
    assert.deepEqual([sent.pickup, sent.delivery_address.city], [false, 'Kochi']);
    await ok('POST', '/labels/queue', admin, { orders: [o._id], queued: true });
    await ok('PATCH', `/orders/${o._id}`, admin, { pickup: true });
    assert.equal((await ok('GET', '/labels', admin)).total, 0);
    // The customer can be changed without an address, but one that is there is never emptied.
    assert.equal((await ok('PATCH', `/customers/${c._id}`, admin, { name: 'Walk In Two', address: '', city: '', state: '' })).name, 'Walk In Two');
    const full = await newCustomer(admin);
    assert.equal((await call('PATCH', `/customers/${full._id}`, admin, { address: '', city: '', state: '', postal_code: '' })).data.field, 'address');
});

test('a packed pickup order can still be sent, with the shipping the customer pays', async () => {
    const p = await newProduct(admin);
    const o = await newOrder(admin, [line(p.variant, 2)], { pickup: true });
    await mustMove(admin, o._id, 'packing');
    const packed = await mustMove(admin, o._id, 'packed');
    const sent = await ok('PATCH', `/orders/${o._id}`, admin, { pickup: false, delivery_address: address, shipping_charged: 80 });
    assert.deepEqual([sent.status, sent.pickup, sent.shipping_charged, sent.total_amount, sent.balance], ['packed', false, 80, packed.total_amount + 80, packed.balance + 80]);
    assert.deepEqual(sent.allowed_statuses.next, ['shipped', 'cancelled']);
    assert.equal((await ok('GET', '/labels', admin)).packed_unprinted, 1);
    const paid = await ok('POST', '/payments', admin, { order: o._id, amount: sent.balance, method: 'upi' });
    assert.equal(paid.amount, sent.balance);
    // Taken out of the way of the next test.
    await mustMove(admin, o._id, 'cancelled', { remarks: 'Test is over', restock: true });
});

test('a pickup order is handed over without a courier', async () => {
    const p = await newProduct(admin);
    const o = await newOrder(admin, [line(p.variant, 2)], { pickup: true });
    const parcel = await newOrder(admin, [line(p.variant)]);
    for (const x of [o, parcel]) { await mustMove(admin, x._id, 'packing'); await mustMove(admin, x._id, 'packed'); }
    const ids = async (path: string) => (await ok('GET', path, admin)).items.map((x: any) => x._id);
    assert.deepEqual(await ids('/orders?queue=to_pickup'), [o._id]);
    assert.deepEqual(await ids('/orders?queue=to_ship'), [parcel._id]);
    assert.deepEqual(await ids('/orders?pickup=true&status=packed'), [o._id]);
    assert.deepEqual(await ids('/shipping'), [parcel._id]);
    assert.equal((await ok('GET', '/labels', admin)).packed_unprinted, 1);
    assert.equal((await call('POST', '/labels/queue', admin, { orders: [o._id], queued: true })).status, 409);
    assert.equal((await call('PATCH', `/shipping/${o._id}`, admin, { tracking_id: 'X' })).status, 409);
    const ready = await ok('GET', `/orders/${o._id}`, admin);
    assert.deepEqual(ready.allowed_statuses.next, ['delivered', 'cancelled']);
    assert.equal(ready.allowed_statuses.override.includes('shipped'), false);
    assert.equal((await move(admin, o._id, 'shipped', { override: true, remarks: 'Try it' })).status, 409);
    assert.equal((await ok('GET', '/notifications', admin)).find((n: any) => n.key === 'to_pickup').count, 1);
    assert.equal((await move((await signIn('packing_staff')).token, o._id, 'delivered')).status, 403);
    const done = await mustMove(admin, o._id, 'delivered');
    assert.equal(done.shipping.shipped_at, null);
    assert.ok(done.shipping.delivered_at);
    assert.equal((await ok('GET', '/notifications', admin)).some((n: any) => n.key === 'expense' || n.key === 'to_pickup'), false);
    const day = await ok('GET', '/day-summary', admin);
    assert.deepEqual([day.events.picked_up.length, day.events.delivered.length, day.pending.to_pickup, day.pending.to_ship], [1, 0, 0, 1]);
    assert.equal(await stockOf(admin, p._id), 7);
    assert.equal((await mustMove(admin, o._id, 'returned', { remarks: 'Wrong size' })).stock_state, 'awaiting_inspection');
});
