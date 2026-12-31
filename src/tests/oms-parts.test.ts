import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { call, line, move, mustMove, newOrder, newProduct, ok, signIn, start, stockOf, stop } from './oms-helpers.js';
import { recoverStockTasks } from '../modules/oms/jobs/recover-stock.job.js';
import OmsMaterial, { OmsMaterialMovement } from '../modules/oms/models/OmsMaterial.js';
import OmsOrder from '../modules/oms/models/OmsOrder.js';

let admin: string;
before(async () => { await start(); admin = (await signIn('admin')).token; });
after(stop);
const material = (name: string, initial_stock: number) => ok('POST', '/inventory/materials', admin, { name, initial_stock, supplier: 'Wood Mart', cost: 100 });
const left = async (id: string) => (await ok('GET', '/inventory/materials?limit=100', admin)).items.find((m: any) => m._id === id).stock as number;
let n = 0;
/** The example of the business: a card that is also sold alone, a piece of wood, and a stand made of one of each. */
const setUp = async (cards = 20, wood = 10) => {
    n++;
    const card = await newProduct(admin, { name: `NFC Google Card ${n}`, initial_stock: cards });
    const piece = await material(`Wood piece ${n}`, wood);
    const stand = await newProduct(admin, { name: `NFC Google Stand ${n}`, initial_stock: 0, parts: [{ variant: card.variant, quantity: 1 }, { material: piece._id, quantity: 1 }] });
    const now = async () => [await stockOf(admin, card._id), await left(piece._id)];
    return { card, piece, stand, now };
};
const pack = async (id: string) => { await mustMove(admin, id, 'packing'); return mustMove(admin, id, 'packed'); };

test('packing a stand takes one card and one piece of wood, and nothing earlier', async () => {
    const { card, piece, stand, now } = await setUp();
    assert.deepEqual([stand.track_stock, stand.can_make, stand.parts.map((p: any) => p.name)], [false, 10, [card.name, piece.name]]);
    const o = await newOrder(admin, [line(stand.variant, 2), line(card.variant, 3)]);
    await mustMove(admin, o._id, 'packing');
    assert.deepEqual(await now(), [20, 10], 'only when it is packed');
    await mustMove(admin, o._id, 'packed');
    assert.deepEqual(await now(), [15, 8], 'two for the stands and three sold alone');
    assert.equal((await ok('GET', `/products/${stand._id}`, admin)).can_make, 8);
    await mustMove(admin, o._id, 'shipped', { override: true, remarks: 'Sent', shipping: await courier() });
    assert.deepEqual(await now(), [15, 8], 'only once');
    const [used] = (await ok('GET', `/inventory/materials/movements?material=${piece._id}`, admin)).items;
    assert.deepEqual([used.type, used.quantity, used.order_number, used.product_name, used.product_quantity], ['order_packed', -2, o.order_number, stand.name, 2]);
    const [moved] = (await ok('GET', `/inventory/movements?product=${card._id}`, admin)).items;
    assert.deepEqual([moved.quantity, moved.order_number, moved.reason], [-5, o.order_number, `Part of ${stand.name}`]);
});
const courier = async () => {
    const list = await ok('GET', '/couriers', admin);
    const c = list[0] ?? (await ok('POST', '/couriers', admin, { name: 'DTDC' }));
    return { courier: c._id, tracking_id: 'T1', actual_expense: 50 };
};

test('moving back, cancelling and returning bring back exactly what was taken', async () => {
    const { card, piece, stand, now } = await setUp();
    const o = await newOrder(admin, [line(stand.variant, 4)]);
    await pack(o._id);
    assert.deepEqual(await now(), [16, 6]);
    // The product changes afterwards; this order still gives back what it took.
    await ok('PATCH', `/products/${stand._id}`, admin, { parts: [{ material: piece._id, quantity: 2 }] });
    await mustMove(admin, o._id, 'packing', { override: true, remarks: 'Wrong colour' });
    assert.deepEqual(await now(), [20, 10]);
    await mustMove(admin, o._id, 'packed');
    assert.deepEqual(await now(), [20, 2], 'packed again with the parts of today');
    await mustMove(admin, o._id, 'cancelled', { restock: true, override: true, remarks: 'Changed their mind' });
    assert.deepEqual(await now(), [20, 10]);
    // Returned: the card is fine, one piece of wood is broken.
    await ok('PATCH', `/products/${stand._id}`, admin, { parts: [{ variant: card.variant, quantity: 1 }, { material: piece._id, quantity: 1 }] });
    const r = await newOrder(admin, [line(stand.variant, 2)]);
    await pack(r._id);
    await mustMove(admin, r._id, 'cancelled', { restock: false, override: true, remarks: 'Refused' });
    assert.deepEqual(await now(), [18, 8]);
    const lines = (wood: number) => ({ lines: [{ variant: card.variant, restock: 2 }, { variant: piece._id, restock: wood }] });
    assert.equal((await call('POST', `/orders/${r._id}/inspect`, admin, lines(3))).status, 400);
    await ok('POST', `/orders/${r._id}/inspect`, admin, lines(1));
    assert.deepEqual(await now(), [20, 9]);
    const types = (await ok('GET', `/inventory/materials/movements?material=${piece._id}`, admin)).items.map((m: any) => m.type);
    assert.deepEqual(types.slice(0, 3).sort(), ['cancel_restock', 'order_packed', 'write_off']);
    // Deleting a packed order can put the parts back too.
    const d = await newOrder(admin, [line(stand.variant, 1)]);
    await pack(d._id);
    await ok('POST', `/orders/${d._id}/delete`, admin, { reason: 'Test order', restock: true });
    assert.deepEqual(await now(), [20, 9]);
});

test('a missing part stops packing and nothing is taken; races never take too much', async () => {
    const { card, piece, stand, now } = await setUp(20, 3);
    const o = await newOrder(admin, [line(stand.variant, 4)]);
    await mustMove(admin, o._id, 'packing');
    const refused = await move(admin, o._id, 'packed');
    assert.deepEqual([refused.status, refused.body.data.code, refused.body.data.lines.map((l: any) => [l.name, l.needed, l.available])], [409, 'INSUFFICIENT_STOCK', [[piece.name, 4, 3]]]);
    assert.deepEqual(await now(), [20, 3]);
    await mustMove(admin, o._id, 'packed', { allow_oversell: true });
    assert.deepEqual(await now(), [16, -1]);
    await mustMove(admin, o._id, 'packing', { override: true, remarks: 'Wait for wood' });
    assert.deepEqual(await now(), [20, 3]);
    const orders = await Promise.all([1, 2, 3, 4, 5].map(() => newOrder(admin, [line(stand.variant, 1)])));
    for (const x of orders) await mustMove(admin, x._id, 'packing');
    const all = await Promise.all(orders.map((x) => move(admin, x._id, 'packed')));
    assert.deepEqual(all.map((r) => r.status).sort(), [200, 200, 200, 409, 409]);
    assert.deepEqual(await now(), [17, 0]);
    assert.equal(await stockOf(admin, card._id), 17);
});

test('which products can have parts and be parts', async () => {
    const { card, piece, stand } = await setUp();
    const patch = async (id: string, body: object) => { const r = await call('PATCH', `/products/${id}`, admin, body); return [r.status, r.data?.field]; };
    assert.deepEqual(await patch(card._id, { parts: [{ variant: card.variant, quantity: 1 }] }), [400, 'parts.0']);
    assert.deepEqual(await patch(card._id, { parts: [{ variant: stand.variant, quantity: 1 }] }), [400, 'parts.0'], 'no parts of parts');
    assert.deepEqual(await patch(card._id, { parts: [{ material: piece._id, quantity: 1 }] }), [409, 'parts'], 'the stand needs its stock');
    assert.deepEqual(await patch(card._id, { track_stock: false }), [409, 'track_stock']);
    assert.deepEqual(await patch(stand._id, { product_type: 'service' }), [400, 'parts']);
    assert.equal((await patch(stand._id, { parts: [{ material: piece._id, quantity: 1 }, { material: piece._id, quantity: 2 }] }))[0], 422);
    assert.equal((await patch(stand._id, { parts: [{ material: piece._id, variant: card.variant, quantity: 1 }] }))[0], 422);
    assert.equal((await patch(stand._id, { parts: [{ material: piece._id, quantity: 0 }] }))[0], 422);
    assert.equal((await call('POST', `/products/${card._id}/variants`, admin, { attributes: [{ name: 'Colour', value: 'Red' }] })).status, 409);
    const spare = await newProduct(admin, { initial_stock: 0 });
    await ok('PATCH', `/products/${stand._id}`, admin, { parts: [{ variant: spare.variant, quantity: 1 }] });
    assert.equal((await call('DELETE', `/products/${spare._id}`, admin)).status, 409);
    assert.equal((await call('POST', `/inventory/${stand.variant}/movements`, admin, { type: 'addition', quantity: 5, reason: 'Made today' })).status, 400);
    assert.equal((await ok('PATCH', `/products/${stand._id}`, admin, { track_stock: true })).track_stock, false, 'parts win');
    // Without parts it is an ordinary product again.
    const plain = await ok('PATCH', `/products/${stand._id}`, admin, { parts: [], track_stock: true });
    assert.deepEqual([plain.track_stock, plain.can_make, plain.parts], [true, null, []]);
    await ok('PATCH', `/products/${card._id}`, admin, { track_stock: false });
});

test('an order from before the parts were set up takes them, and one packed earlier gives back its own stock', async () => {
    const card = await newProduct(admin, { initial_stock: 10 });
    const stand = await newProduct(admin, { initial_stock: 5 });
    const [packed, open] = [await newOrder(admin, [line(stand.variant, 2)]), await newOrder(admin, [line(stand.variant, 1)])];
    await pack(packed._id);
    assert.equal(await stockOf(admin, stand._id), 3);
    await ok('PATCH', `/products/${stand._id}`, admin, { parts: [{ variant: card.variant, quantity: 1 }] });
    await pack(open._id);
    assert.deepEqual([await stockOf(admin, stand._id), await stockOf(admin, card._id)], [3, 9]);
    await mustMove(admin, packed._id, 'cancelled', { restock: true, override: true, remarks: 'Cancelled' });
    assert.deepEqual([await stockOf(admin, stand._id), await stockOf(admin, card._id)], [5, 9]);
});

test('a crash after the first material was taken is rolled back, then packing works', async () => {
    const { piece, stand, now } = await setUp();
    const o = await newOrder(admin, [line(stand.variant, 2)]);
    await mustMove(admin, o._id, 'packing');
    const key = `order:${o._id}:1:pack:${piece._id}`;
    const me = (await OmsOrder.findById(o._id).lean())!.created_by;
    await OmsMaterialMovement.create({
        idempotency_key: key, state: 'pending', material: piece._id, material_name: piece.name, type: 'order_packed', quantity: -2, currency: 'INR',
        order: o._id, order_number: o.order_number, stock_cycle: 1, employee: me, employee_name: 'x',
    });
    await OmsMaterial.updateOne({ _id: piece._id }, { $set: { stock: 8 }, $push: { recent_ops: { key, prev: 10, next: 8 } } });
    await OmsOrder.collection.updateOne({ _id: new Types.ObjectId(o._id as string) }, {
        $set: { updated_at: new Date(0), stock_task: { kind: 'pack', movement: 'order_packed', lines: [], final_state: 'none', reason: '', by: me, by_name: 'x' }, lock: { id: 'dead', until: new Date(0) } },
    });
    await recoverStockTasks();
    assert.deepEqual(await now(), [20, 10]);
    await mustMove(admin, o._id, 'packed');
    assert.deepEqual(await now(), [18, 8]);
});
