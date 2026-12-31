import { call, line, move, mustMove, newOrder, newProduct, ok, signIn, start, stockOf, stop } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import OmsOrder from '../modules/oms/models/OmsOrder.js';
import OmsInventoryMovement from '../modules/oms/models/OmsInventoryMovement.js';
import { OmsVariant } from '../modules/oms/models/OmsProduct.js';
import { recoverStockTasks } from '../modules/oms/jobs/recover-stock.job.js';
import { transactionsSupported } from '../modules/oms/utils/atomic.js';

let admin: Awaited<ReturnType<typeof signIn>>;
before(async () => {
    await start();
    admin = await signIn('admin');
    console.log(`transactions supported: ${await transactionsSupported()}`);
});
after(stop);
const packing = async (items: unknown[], extra = {}) => {
    const o = await newOrder(admin.token, items, extra);
    await mustMove(admin.token, o._id, 'packing');
    return o;
};
const history = (variant: string) => OmsInventoryMovement.find({ variant, state: 'applied' }).sort({ created_at: 1, _id: 1 }).lean();

test('stock leaves only when packed, exactly once, even when several people press Packed', async () => {
    const p = await newProduct(admin.token);
    const o = await packing([line(p.variant, 2), line(p.variant, 1)]);
    assert.equal(await stockOf(admin.token, p._id), 10);
    const all = await Promise.all(Array.from({ length: 8 }, () => move(admin.token, o._id, 'packed')));
    assert.ok(all.every((r) => r.status === 200), JSON.stringify(all.map((r) => r.body.message)));
    assert.equal(await stockOf(admin.token, p._id), 7);
    await mustMove(admin.token, o._id, 'packed');
    assert.equal(await stockOf(admin.token, p._id), 7);
    const moves = await history(p.variant);
    assert.deepEqual(moves.map((m) => [m.type, m.quantity, m.previous_stock, m.new_stock]), [['initial', 10, 0, 10], ['order_packed', -3, 10, 7]]);
    assert.equal(moves[1].order_number, o.order_number);
    assert.equal((await ok('GET', `/orders/${o._id}`, admin.token)).status_history.filter((h: any) => h.to === 'packed').length, 1);
});

test('no overselling: all or nothing, races included; only an admin can override', async () => {
    const [p, q] = [await newProduct(admin.token, { initial_stock: 5 }), await newProduct(admin.token, { initial_stock: 0 })];
    const manager = await signIn('order_manager');
    const both = await packing([line(p.variant, 1), line(q.variant, 1)]);
    const refused = await move(manager.token, both._id, 'packed');
    assert.equal(refused.status, 409);
    assert.equal(refused.body.data.code, 'INSUFFICIENT_STOCK');
    assert.equal(await stockOf(admin.token, p._id), 5, 'nothing was taken');
    assert.equal((await move(manager.token, both._id, 'packed', { allow_oversell: true })).status, 403);
    assert.equal((await mustMove(admin.token, both._id, 'packed', { allow_oversell: true })).status, 'packed');
    assert.deepEqual([await stockOf(admin.token, p._id), await stockOf(admin.token, q._id)], [4, -1]);
    const rivals = await Promise.all([1, 2, 3].map(() => packing([line(p.variant, 2)])));
    const res = await Promise.all(rivals.map((o) => move(admin.token, o._id, 'packed')));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 200, 409]);
    assert.equal(await stockOf(admin.token, p._id), 0);
});

test('cancelling a packed order: put back now, or inspect first', async () => {
    const p = await newProduct(admin.token);
    const [a, b] = [await packing([line(p.variant, 2)]), await packing([line(p.variant, 3)])];
    await mustMove(admin.token, a._id, 'packed');
    await mustMove(admin.token, b._id, 'packed');
    assert.equal(await stockOf(admin.token, p._id), 5);
    assert.equal((await move(admin.token, a._id, 'cancelled')).body.data.code, 'RESTOCK_REQUIRED');
    await mustMove(admin.token, a._id, 'cancelled', { restock: true });
    assert.equal(await stockOf(admin.token, p._id), 7);
    await mustMove(admin.token, b._id, 'cancelled', { restock: false });
    assert.equal(await stockOf(admin.token, p._id), 7);
    await ok('POST', `/orders/${b._id}/inspect`, admin.token, { lines: [{ variant: p.variant, restock: 1 }], notes: 'Two scratched' });
    assert.equal(await stockOf(admin.token, p._id), 8);
    assert.equal((await call('POST', `/orders/${b._id}/inspect`, admin.token, { lines: [{ variant: p.variant, restock: 1 }] })).status, 409);
    const early = await packing([line(p.variant, 1)]);
    await mustMove(admin.token, early._id, 'cancelled');
    assert.equal(await stockOf(admin.token, p._id), 8, 'nothing to restore before packing');
});

test('skipping straight to shipped needs a tracking ID but no reason', async () => {
    const p = await newProduct(admin.token);
    const [courier] = await ok('GET', '/couriers', admin.token);
    const o = await packing([line(p.variant, 1)]);
    assert.equal((await move(admin.token, o._id, 'shipped', { override: true, shipping: { courier: courier._id } })).status, 422);
    const shipped = await mustMove(admin.token, o._id, 'shipped', { override: true, shipping: { courier: courier._id, tracking_id: 'D 1', actual_expense: 60 } });
    assert.equal(shipped.status, 'shipped');
    assert.equal(await stockOf(admin.token, p._id), 9);
});

test('staff who may not see courier costs still enter them when shipping, and never get them back', async () => {
    const p = await newProduct(admin.token);
    const [courier] = await ok('GET', '/couriers', admin.token);
    const shipper = await signIn('order_manager', { revoked_permissions: ['shipping.expense'] });
    const o = await packing([line(p.variant, 1)]);
    await mustMove(shipper.token, o._id, 'packed');
    await mustMove(shipper.token, o._id, 'shipped', { shipping: { courier: courier._id, tracking_id: 'D 2', actual_expense: 73 } });
    const seen = await ok('GET', `/orders/${o._id}`, shipper.token);
    assert.equal('actual_expense' in seen.shipping, false);
    assert.equal(seen.activity.some((l: { action: string }) => l.action === 'shipping.expense_updated'), false);
    const full = await ok('GET', `/orders/${o._id}`, admin.token);
    assert.equal(full.shipping.actual_expense, 73);
    assert.equal(full.activity.filter((l: { action: string }) => l.action === 'shipping.expense_updated').length, 1);
});

test('returns wait for inspection; reopening and packing again deducts again', async () => {
    const p = await newProduct(admin.token);
    const courier = await ok('POST', '/couriers', admin.token, { name: 'Blue Express' });
    const o = await packing([line(p.variant, 4)]);
    await mustMove(admin.token, o._id, 'packed');
    assert.equal((await move(admin.token, o._id, 'shipped')).status, 422, 'courier needed');
    const untracked = await move(admin.token, o._id, 'shipped', { shipping: { courier: courier._id, tracking_id: '  ' } });
    assert.equal(untracked.status, 422, 'tracking ID needed');
    assert.equal((await ok('GET', `/orders/${o._id}`, admin.token)).status, 'packed');
    const unpaid = await move(admin.token, o._id, 'shipped', { shipping: { courier: courier._id, tracking_id: 'BE 1' } });
    assert.equal(unpaid.status, 422, 'shipping amount needed');
    assert.equal((await move(admin.token, o._id, 'shipped', { shipping: { courier: courier._id, tracking_id: 'BE 1', actual_expense: -5 } })).status, 422);
    await mustMove(admin.token, o._id, 'shipped', { shipping: { courier: courier._id, tracking_id: 'BE 1', actual_expense: 60 } });
    assert.equal((await call('PATCH', `/shipping/${o._id}`, admin.token, { tracking_id: '' })).status, 400, 'cannot be emptied later');
    await mustMove(admin.token, o._id, 'returned', { remarks: 'Refused at door' });
    assert.equal(await stockOf(admin.token, p._id), 6);
    assert.equal((await ok('GET', '/orders?queue=to_inspect', admin.token)).total, 1);
    assert.equal((await call('POST', `/orders/${o._id}/inspect`, admin.token, { lines: [{ variant: p.variant, restock: 5 }] })).status, 400);
    const done = await ok('POST', `/orders/${o._id}/inspect`, admin.token, { lines: [{ variant: p.variant, restock: 3 }] });
    assert.equal(done.stock_state, 'inspected');
    assert.equal(await stockOf(admin.token, p._id), 9);
    assert.deepEqual((await history(p.variant)).slice(-2).map((m) => [m.type, m.quantity]), [['return_restock', 3], ['write_off', 0]]);
    await mustMove(admin.token, o._id, 'packing', { override: true, remarks: 'Send again' });
    await mustMove(admin.token, o._id, 'packed');
    assert.equal(await stockOf(admin.token, p._id), 5);
    await mustMove(admin.token, o._id, 'packing', { override: true, remarks: 'Unpack' });
    assert.equal(await stockOf(admin.token, p._id), 9, 'unpacking returns the goods');
});

test('a crash in the middle of packing is rolled back, then packing works', async () => {
    const [p, q] = [await newProduct(admin.token), await newProduct(admin.token)];
    const o = await packing([line(p.variant, 2), line(q.variant, 2)]);
    // The state a server dying after the first product leaves on a MongoDB without transactions.
    const key = `order:${o._id}:1:pack:${p.variant}`;
    await OmsInventoryMovement.create({
        idempotency_key: key, state: 'pending', product: p._id, variant: p.variant, product_name: p.name, sku: p.sku, type: 'order_packed', quantity: -2,
        order: o._id, order_number: o.order_number, stock_cycle: 1, employee: admin.id, employee_name: 'x',
    });
    await OmsVariant.updateOne({ _id: p.variant }, { $set: { stock: 8 }, $push: { recent_ops: { key, prev: 10, next: 8 } } });
    await OmsOrder.collection.updateOne({ _id: new Types.ObjectId(o._id as string) }, {
        $set: { updated_at: new Date(0), stock_task: { kind: 'pack', movement: 'order_packed', lines: [], final_state: 'none', reason: '', by: new Types.ObjectId(admin.id), by_name: 'x' }, lock: { id: 'dead', until: new Date(0) } },
    });
    await recoverStockTasks();
    assert.equal(await stockOf(admin.token, p._id), 10);
    assert.equal((await OmsOrder.findById(o._id).lean())!.stock_task, null);
    await mustMove(admin.token, o._id, 'packed');
    assert.deepEqual([await stockOf(admin.token, p._id), await stockOf(admin.token, q._id)], [8, 8]);
});

test('a crash in the middle of putting goods back is finished, not repeated', async () => {
    const p = await newProduct(admin.token);
    const o = await packing([line(p.variant, 4)]);
    await mustMove(admin.token, o._id, 'packed');
    await OmsOrder.collection.updateOne({ _id: new Types.ObjectId(o._id as string) }, {
        $set: {
            status: 'cancelled', updated_at: new Date(0),
            stock_task: { kind: 'restore', movement: 'cancel_restock', lines: [{ variant: new Types.ObjectId(p.variant), restock: 4 }], final_state: 'none', reason: '', by: new Types.ObjectId(admin.id), by_name: 'x' },
        },
    });
    await recoverStockTasks();
    await recoverStockTasks();
    assert.equal(await stockOf(admin.token, p._id), 10);
});

test('manual stock changes, variants and low-stock alerts', async () => {
    const p = await newProduct(admin.token, {
        sku: 'CARD', variants: [
            { sku: 'CARD-BLK', attributes: [{ name: 'Colour', value: 'Black' }, { name: 'Size', value: 'S' }], initial_stock: 5, low_stock_threshold: 5 },
            { sku: 'CARD-WHT', attributes: [{ name: 'Colour', value: 'White' }], price: 900, initial_stock: 50, low_stock_threshold: 5 },
        ],
    });
    const [black, white] = p.variants;
    assert.deepEqual([black.name, black.price, white.price, p.total_stock], ['Black / S', 799, 900, 55]);
    assert.equal((await call('POST', '/products', admin.token, { name: 'Dup', sku: 'CARD-BLK', category: p.category, default_price: 1, currency: 'INR', product_type: 'physical' })).status, 409);
    assert.deepEqual((await ok('GET', '/inventory?low=true&search=card', admin.token)).items.map((i: any) => i.sku), ['CARD-BLK']);
    const post = (id: string, body: unknown) => call('POST', `/inventory/${id}/movements`, admin.token, body);
    assert.equal((await post(black._id, { type: 'addition', quantity: 10, request_id: 'add-stock-1' })).data.stock, 15);
    assert.equal((await post(black._id, { type: 'addition', quantity: 10, request_id: 'add-stock-1' })).data.stock, 15, 'same request, one change');
    assert.equal((await post(black._id, { type: 'adjustment', counted_stock: 12, reason: 'Counted' })).data.stock, 12);
    assert.equal((await post(black._id, { type: 'adjustment', quantity: -13, reason: 'Broken' })).status, 409);
    assert.equal((await post(black._id, { type: 'adjustment', quantity: -1 })).status, 400, 'reason needed');
    assert.equal((await post(black._id, { type: 'initial', quantity: 5 })).status, 409);
    assert.equal((await ok('GET', `/inventory/movements?variant=${black._id}`, admin.token)).items[0].quantity, -3);
    assert.equal((await call('DELETE', `/products/${p._id}`, admin.token)).status, 409, 'history is protected');
});

test('adding variants to a simple product, and products without stock tracking', async () => {
    const p = await newProduct(admin.token);
    const add = () => call('POST', `/products/${p._id}/variants`, admin.token, { sku: `${p.sku}-L`, attributes: [{ name: 'Size', value: 'L' }], initial_stock: 4 });
    assert.equal((await add()).status, 409);
    await ok('POST', `/inventory/${p.variant}/movements`, admin.token, { type: 'adjustment', counted_stock: 0, reason: 'Moving to variants' });
    const done = await add();
    assert.deepEqual([done.data.has_variants, done.data.variants.length, done.data.total_stock], [true, 1, 4]);
    const digital = await newProduct(admin.token, { product_type: 'digital', track_stock: false, initial_stock: 0 });
    const o = await packing([line(digital.variant, 3)]);
    await mustMove(admin.token, o._id, 'packed');
    assert.equal(await stockOf(admin.token, digital._id), 0);
});
