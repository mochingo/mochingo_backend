import { start, stop, call, ok, signIn, newProduct, newOrder, line, move, mustMove, stockOf } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import OmsOrder from '../modules/oms/models/OmsOrder.js';

let admin = '';
let packer = '';
let p: { _id: string; variant: string }[] = [];
before(async () => {
    await start();
    admin = (await signIn('admin')).token;
    packer = (await signIn('packing_staff')).token;
    p = [await newProduct(admin, { initial_stock: 10 }), await newProduct(admin, { initial_stock: 0 }), await newProduct(admin, { initial_stock: 0 })];
});
after(stop);

const mark = (o: any, i: number, body: unknown, token = packer) => call('POST', `/orders/${o._id}/items/${o.items[i]._id}/packing`, token, body);
const marks = async (o: any) => (await ok('GET', `/orders/${o._id}`, admin)).items.map((i: any) => [i.packed, i.out_of_stock]);
const waiting = async (token = packer) => {
    const list = await ok('GET', '/orders?queue=waiting_stock', token);
    const notice = (await ok('GET', '/notifications', token)).find((n: any) => n.key === 'waiting_stock');
    assert.equal(notice?.count ?? 0, list.total, 'the bell and the list agree');
    return list.items.map((o: any) => o._id) as string[];
};
const three = async () => {
    const o = await newOrder(admin, p.map((x) => line(x.variant)));
    await mustMove(packer, o._id, 'packing');
    return o;
};

test('one of three products is packed, the others wait for stock and are packed later', async () => {
    const o = await newOrder(admin, p.map((x) => line(x.variant)));
    assert.equal((await mark(o, 0, { state: 'packed' })).status, 409, 'packing has not started');
    await mustMove(packer, o._id, 'packing');
    assert.equal((await mark(o, 0, { state: 'packed' })).status, 200);
    assert.deepEqual(await waiting(), []);
    await mark(o, 1, { state: 'out_of_stock' });
    await mark(o, 2, { state: 'out_of_stock' });
    assert.deepEqual(await marks(o), [[1, false], [0, true], [0, true]]);
    assert.deepEqual(await waiting(), [o._id]);
    assert.equal(await stockOf(admin, p[0]._id), 10, 'stock moves once, with the whole order');

    const refused = await move(packer, o._id, 'packed');
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /missing_packed/);
    // The goods arrived.
    for (const x of [p[1], p[2]]) await ok('POST', `/inventory/${x.variant}/movements`, admin, { type: 'addition', quantity: 5, reason: '' });
    await mark(o, 1, { state: 'packed' });
    await mustMove(packer, o._id, 'packed', { missing_packed: true });
    assert.deepEqual(await marks(o), [[1, false], [1, false], [1, false]]);
    assert.deepEqual(await waiting(), []);
    assert.deepEqual([await stockOf(admin, p[0]._id), await stockOf(admin, p[1]._id), await stockOf(admin, p[2]._id)], [9, 4, 4]);

    await mustMove(admin, o._id, 'packing', { override: true, remarks: 'Open it again' });
    assert.deepEqual(await marks(o), [[0, false], [0, false], [0, false]]);
    assert.equal(await stockOf(admin, p[0]._id), 10);
});

test('part of the pieces of one product, and what is refused', async () => {
    const o = await newOrder(admin, [line(p[0].variant, 3), line(p[1].variant)]);
    await mustMove(packer, o._id, 'packing');
    assert.equal((await mark(o, 0, { state: 'out_of_stock', packed: 3 })).status, 422);
    assert.equal((await mark(o, 0, { state: 'out_of_stock', packed: -1 })).status, 422);
    assert.equal((await mark({ ...o, items: [{ _id: o._id }] }, 0, { state: 'packed' })).status, 404);
    const reader = (await signIn('packing_staff', { revoked_permissions: ['orders.pack', 'orders.update_status'] })).token;
    assert.equal((await mark(o, 0, { state: 'packed' }, reader)).status, 403);
    await mark(o, 0, { state: 'out_of_stock', packed: 1 });
    await mark(o, 0, { state: 'out_of_stock', packed: 1 });
    assert.deepEqual(await marks(o), [[1, true], [0, false]]);
    const log = (await ok('GET', `/orders/${o._id}`, admin)).activity.filter((l: any) => l.action === 'order.item_packed');
    assert.equal(log.length, 1, 'a repeat is not logged twice');

    // The customer takes only what is there.
    const items = (await ok('GET', `/orders/${o._id}`, admin)).items;
    await ok('PATCH', `/orders/${o._id}`, admin, { items: [{ _id: items[0]._id, variant: p[0].variant, quantity: 1, unit_price: 100 }], final_product_amount: 100 });
    assert.deepEqual(await marks(o), [[1, false]]);
    assert.ok(!(await waiting()).includes(o._id));
    await mustMove(packer, o._id, 'packed');
});

test('cancelling clears the mark, and orders from before this existed still work', async () => {
    const o = await three();
    await mark(o, 1, { state: 'out_of_stock' });
    await mustMove(admin, o._id, 'cancelled', { remarks: 'Too late' });
    assert.ok(!(await waiting()).includes(o._id));
    assert.equal(await stockOf(admin, p[0]._id), 9);

    const old = await three();
    await OmsOrder.collection.updateOne({ order_number: old.order_number }, { $unset: { 'items.$[].packed': '', 'items.$[].out_of_stock': '' } });
    const items = old.items.map((i: any) => ({ _id: i._id, variant: i.variant, quantity: 2, unit_price: 100 }));
    await ok('PATCH', `/orders/${old._id}`, admin, { items, final_product_amount: 600 });
    await mark(old, 2, { state: 'out_of_stock' });
    assert.deepEqual(await marks(old), [[0, false], [0, false], [0, true]]);
});
