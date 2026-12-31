import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { call, line, mustMove, newOrder, newProduct, ok, signIn, start, stockOf, stop } from './oms-helpers.js';

let admin: string;
before(async () => { await start(); admin = (await signIn('admin')).token; });
after(stop);
const copyOf = (id: string) => mongoose.connection.collection('oms_deleted_orders').findOne({ _id: new mongoose.Types.ObjectId(id) });
const status = async (path: string, token = admin) => (await call('GET', path, token)).status;

test('an admin deletes an order, and it counts nowhere any more', async () => {
    const p = await newProduct(admin);
    const start = await stockOf(admin, p._id);
    const o = await newOrder(admin, [line(p.variant, 2)]);
    await ok('POST', '/payments', admin, { order: o._id, amount: 50, method: 'cash' });
    await mustMove(admin, o._id, 'packing');
    await mustMove(admin, o._id, 'packed');
    assert.equal(await stockOf(admin, p._id), start - 2);
    const asked = await call('POST', `/orders/${o._id}/delete`, admin, {});
    assert.deepEqual([asked.status, asked.data.field], [422, 'restock']);
    assert.equal(await status(`/orders/${o._id}`), 200);
    assert.deepEqual(await ok('POST', `/orders/${o._id}/delete`, admin, { restock: true, reason: 'Entered twice' }), { deleted: true });
    assert.equal(await status(`/orders/${o._id}`), 404);
    assert.equal(await stockOf(admin, p._id), start);
    assert.equal((await ok('GET', '/orders', admin)).total, 0);
    assert.equal((await ok('GET', '/payments', admin)).total, 0);
    assert.deepEqual((await ok('GET', '/day-summary', admin)).received, []);
    const copy = (await copyOf(o._id))!;
    assert.deepEqual([copy.order.status, copy.payments.length, copy.reason], ['packed', 1, 'Entered twice']);
    assert.equal((await call('POST', `/orders/${o._id}/delete`, admin, {})).status, 404);
});

test('goods that are gone stay out of stock', async () => {
    const p = await newProduct(admin);
    const start = await stockOf(admin, p._id);
    const o = await newOrder(admin, [line(p.variant, 3)], { pickup: true });
    for (const s of ['packing', 'packed', 'delivered']) await mustMove(admin, o._id, s);
    await ok('POST', `/orders/${o._id}/delete`, admin, { restock: false });
    assert.equal(await stockOf(admin, p._id), start - 3);
});

test('staff ask, and only an admin deletes', async () => {
    const p = await newProduct(admin);
    const staff = (await signIn('order_manager')).token;
    const other = (await signIn('order_manager')).token;
    const packer = (await signIn('packing_staff')).token;
    const o = await newOrder(admin, [line(p.variant)]);
    const path = `/orders/${o._id}`;
    assert.equal((await call('POST', `${path}/delete`, packer, { reason: 'Not needed' })).status, 403);
    assert.equal((await call('POST', `${path}/delete`, staff, {})).data.field, 'reason');
    assert.deepEqual(await ok('POST', `${path}/delete`, staff, { reason: 'Customer never paid' }), { deleted: false });
    const seen = await ok('GET', path, admin);
    assert.deepEqual([seen.delete_request.status, seen.delete_request.reason], ['waiting', 'Customer never paid']);
    assert.equal((await call('POST', `${path}/delete`, other, { reason: 'Me too' })).status, 409);
    const bell = async (token: string) => (await ok('GET', '/notifications', token)).find((n: any) => n.key === 'to_delete')?.count;
    assert.deepEqual([await bell(admin), await bell(staff)], [1, undefined]);
    assert.equal((await ok('GET', '/orders?queue=to_delete', admin)).total, 1);
    // Staff cannot answer it. The admin keeps the order, the employee asks again and takes it back.
    assert.equal((await call('POST', `${path}/delete-request/refuse`, staff, {})).status, 403);
    assert.equal((await ok('POST', `${path}/delete-request/refuse`, admin, { note: 'They paid today' })).delete_request.note, 'They paid today');
    assert.equal(await bell(admin), undefined);
    await ok('POST', `${path}/delete`, staff, { reason: 'Really not needed' });
    assert.equal((await call('DELETE', `${path}/delete-request`, other)).status, 403);
    assert.equal((await ok('DELETE', `${path}/delete-request`, staff)).delete_request, null);
    // Approved.
    await ok('POST', `${path}/delete`, staff, { reason: 'Customer cancelled' });
    assert.deepEqual(await ok('POST', `${path}/delete`, admin, {}), { deleted: true });
    assert.equal(await status(path, staff), 404);
    const copy = (await copyOf(o._id))!;
    assert.equal(copy.reason, 'Customer cancelled');
    assert.ok(copy.requested_by_name);
});
