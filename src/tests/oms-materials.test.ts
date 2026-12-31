import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { call, line, mustMove, newOrder, newProduct, ok, signIn, start, stockOf, stop } from './oms-helpers.js';

let admin: string;
before(async () => { await start(); admin = (await signIn('admin')).token; });
after(stop);
const material = (name: string, extra: Record<string, unknown> = {}) => ok('POST', '/inventory/materials', admin, { name, ...(extra.initial_stock ? { supplier: 'Tag House', cost: 100 } : {}), ...extra });
const left = async (id: string) => (await ok('GET', '/inventory/materials?limit=100', admin)).items.find((m: any) => m._id === id).stock as number;
const change = (id: string, body: Record<string, unknown>, token = admin) => call('POST', `/inventory/materials/${id}/movements`, token, { request_id: randomUUID(), ...body });
const addStock = (variant: string, quantity: number, materials_used?: unknown[], request_id = randomUUID()) =>
    call('POST', `/inventory/${variant}/movements`, admin, { type: 'addition', quantity, reason: 'Made today', request_id, ...(materials_used ? { materials_used } : {}) });

test('buying, using and counting raw materials', async () => {
    const m = await material('NFC tags', { low_stock_threshold: 50 });
    assert.deepEqual([m.stock, m.unit, m.low], [0, 'pieces', true]);
    const twice = await call('POST', '/inventory/materials', admin, { name: ' nfc  TAGS ' });
    assert.deepEqual([twice.status, twice.data.field], [409, 'name']);
    const request_id = randomUUID();
    const buy = { type: 'purchase', quantity: 500, supplier: 'Tag House', cost: 2500.5, request_id };
    assert.equal((await change(m._id, buy)).status, 201);
    await change(m._id, buy);
    assert.equal(await left(m._id), 500, 'sent twice, added once');
    await change(m._id, { type: 'used', quantity: 20, reason: 'Damaged' });
    await change(m._id, { type: 'adjustment', counted_stock: 470, reason: 'Counted' });
    const short = await change(m._id, { type: 'used', quantity: 471, reason: 'Too many' });
    assert.deepEqual([short.status, short.data.field], [409, 'quantity']);
    assert.equal(await left(m._id), 470);
    assert.equal((await change(m._id, { type: 'used', quantity: 1 })).status, 422);
    const rows = (await ok('GET', `/inventory/materials/movements?material=${m._id}`, admin)).items;
    assert.deepEqual(rows.map((r: any) => [r.type, r.quantity, r.new_stock]), [['adjustment', -10, 470], ['used', -20, 480], ['purchase', 500, 500]]);
    assert.deepEqual([rows[2].supplier, rows[2].cost, rows[2].currency], ['Tag House', 2500.5, 'INR']);
});

test('a purchase needs a vendor and a price, also on a new material', async () => {
    const add = (body: object) => call('POST', '/inventory/materials', admin, { name: 'Magnets', ...body });
    assert.equal((await add({ initial_stock: 10 })).status, 422);
    assert.equal((await add({ initial_stock: 10, supplier: 'Magnet Mart' })).status, 422);
    assert.equal((await add({ initial_stock: 10, cost: 50 })).status, 422);
    const m = (await add({ initial_stock: 10, supplier: 'Magnet Mart', cost: 55.5 })).data;
    const [row] = (await ok('GET', `/inventory/materials/movements?material=${m._id}`, admin)).items;
    assert.deepEqual([row.type, row.quantity, row.supplier, row.cost], ['purchase', 10, 'Magnet Mart', 55.5]);
    assert.equal((await change(m._id, { type: 'purchase', quantity: 5, cost: 20 })).status, 422);
    assert.equal((await change(m._id, { type: 'purchase', quantity: 5, supplier: 'Magnet Mart' })).status, 422);
    assert.equal((await change(m._id, { type: 'used', quantity: 5, reason: 'Broken', cost: 20 })).status, 422);
    assert.equal(await left(m._id), 10);
    assert.equal((await add({ name: 'Nothing bought yet' })).status, 201);
});

test('finished stock takes only the materials that were chosen', async () => {
    const [p, nfc, stand] = [await newProduct(admin, { initial_stock: 0 }), await material('NFC', { initial_stock: 500 }), await material('Acrylic', { initial_stock: 40 })];
    assert.equal((await addStock(p.variant, 10)).status, 201);
    assert.equal(await left(nfc._id), 500, 'nothing by itself');
    const request_id = randomUUID();
    const uses = [{ material: nfc._id, quantity: 30 }, { material: stand._id, quantity: 32 }];
    assert.equal((await addStock(p.variant, 30, uses, request_id)).status, 201);
    assert.equal((await addStock(p.variant, 30, uses, request_id)).status, 201);
    assert.deepEqual([await stockOf(admin, p._id), await left(nfc._id), await left(stand._id)], [40, 470, 8]);
    const [row] = (await ok('GET', `/inventory/materials/movements?material=${nfc._id}`, admin)).items;
    assert.deepEqual([row.type, row.quantity, row.product, row.product_quantity], ['used', -30, p._id, 30]);
    // An order takes finished stock and no materials.
    const o = await newOrder(admin, [line(p.variant, 5)]);
    await mustMove(admin, o._id, 'packing');
    await mustMove(admin, o._id, 'packed');
    assert.deepEqual([await stockOf(admin, p._id), await left(nfc._id)], [35, 470]);
});

test('all or nothing when one material is short, and the same form can be sent again', async () => {
    const [p, a, b] = [await newProduct(admin, { initial_stock: 1 }), await material('Paint', { initial_stock: 10, unit: 'ml' }), await material('Screws', { initial_stock: 3 })];
    const request_id = randomUUID();
    const refused = await addStock(p.variant, 5, [{ material: a._id, quantity: 5 }, { material: b._id, quantity: 5 }], request_id);
    assert.deepEqual([refused.status, refused.data.field], [409, 'materials_used.1.quantity']);
    assert.deepEqual([await stockOf(admin, p._id), await left(a._id), await left(b._id)], [1, 10, 3]);
    assert.equal((await ok('GET', `/inventory/materials/movements?material=${a._id}`, admin)).total, 1);
    assert.equal((await addStock(p.variant, 5, [{ material: a._id, quantity: 5 }, { material: b._id, quantity: 3 }], request_id)).status, 201);
    assert.deepEqual([await stockOf(admin, p._id), await left(a._id), await left(b._id)], [6, 5, 0]);
    assert.equal((await addStock(p.variant, 1, [{ material: a._id, quantity: 1 }, { material: a._id, quantity: 1 }])).status, 422);
    const minus = await call('POST', `/inventory/${p.variant}/movements`, admin, { type: 'adjustment', quantity: -1, reason: 'Broken', materials_used: [{ material: a._id, quantity: 1 }] });
    assert.equal(minus.status, 422);
    // Several people at once never take more than there is.
    const all = await Promise.all([1, 2, 3, 4].map(() => addStock(p.variant, 2, [{ material: a._id, quantity: 2 }])));
    assert.deepEqual(all.map((r) => r.status).sort(), [201, 201, 409, 409]);
    assert.deepEqual([await stockOf(admin, p._id), await left(a._id)], [10, 1]);
});

test('a new product or variant can take its materials too', async () => {
    const nfc = await material('NFC chips', { initial_stock: 50 });
    const uses = (quantity: number) => ({ materials_used: [{ material: nfc._id, quantity }] });
    const p = await newProduct(admin, { initial_stock: 10, ...uses(10) });
    assert.deepEqual([await stockOf(admin, p._id), await left(nfc._id)], [10, 40]);
    await newProduct(admin, { initial_stock: 10 });
    assert.equal(await left(nfc._id), 40, 'nothing without the tick');
    const values = (value: string, initial_stock: number) => ({ attributes: [{ name: 'Colour', value }], initial_stock });
    const v = await newProduct(admin, { initial_stock: 0, variants: [values('Black', 4), values('White', 6)], ...uses(10) });
    assert.deepEqual([v.total_stock, await left(nfc._id)], [10, 30]);
    const more = await ok('POST', `/products/${v._id}/variants`, admin, { ...values('Red', 5), ...uses(5) });
    assert.deepEqual([more.total_stock, await left(nfc._id)], [15, 25]);
    const [row] = (await ok('GET', `/inventory/materials/movements?material=${nfc._id}`, admin)).items;
    assert.deepEqual([row.product, row.product_name, row.product_quantity], [v._id, `${v.name}, Red`, 5]);
    // Refused: no product, no variant and no deduction are left behind.
    const { variants: _v, _id: _i, ...body } = p;
    const total = (await ok('GET', '/products', admin)).total;
    const make = (extra: object, token = admin) => call('POST', '/products', token, { name: 'Refused', category: body.category, default_price: 1, currency: 'INR', product_type: 'physical', ...extra });
    const short = await make({ initial_stock: 26, ...uses(26) });
    assert.deepEqual([short.status, short.data.field], [409, 'materials_used.0.quantity']);
    assert.equal((await make({ initial_stock: 0, ...uses(1) })).data.field, 'initial_stock');
    assert.equal((await call('POST', `/products/${v._id}/variants`, admin, { ...values('Blue', 26), ...uses(26) })).status, 409);
    const maker = (await signIn('order_manager', { granted_permissions: ['products.manage'] })).token;
    assert.equal((await make({ initial_stock: 1, ...uses(1) }, maker)).status, 403);
    assert.equal((await ok('GET', '/products', admin)).total, total);
    assert.deepEqual([(await ok('GET', `/products/${v._id}`, admin)).variants.length, await left(nfc._id)], [3, 25]);
});

test('who may see and change them, switching off, and the bell', async () => {
    const m = await material('Boxes', { initial_stock: 5, low_stock_threshold: 5 });
    const manager = (await signIn('order_manager')).token;
    const packer = (await signIn('packing_staff')).token;
    await change(m._id, { type: 'purchase', quantity: 1, supplier: 'Box Shop', cost: 10 });
    assert.equal((await call('GET', '/inventory/materials', packer)).status, 403);
    assert.equal((await change(m._id, { type: 'purchase', quantity: 1, supplier: 'Box Shop', cost: 10 }, manager)).status, 403);
    assert.equal((await call('POST', '/inventory/materials', manager, { name: 'Other' })).status, 403);
    const rows = (await ok('GET', '/inventory/materials/movements?type=purchase', manager)).items;
    assert.ok(rows.length && rows.every((r: any) => !('cost' in r)), 'no costs for people who only look');
    const bell = async () => (await ok('GET', '/notifications', admin)).find((n: any) => n.key === 'materials')?.count ?? 0;
    const before = await bell();
    await change(m._id, { type: 'used', quantity: 1, reason: 'Packing' });
    assert.equal(await bell(), before + 1);
    assert.equal((await ok('PATCH', `/inventory/materials/${m._id}`, admin, { is_active: false, name: 'Old boxes' })).name, 'Old boxes');
    assert.equal(await bell(), before);
    assert.ok(!(await ok('GET', '/inventory/materials?limit=100', admin)).items.some((x: any) => x._id === m._id));
    assert.equal((await ok('GET', '/inventory/materials?inactive=true', admin)).items[0]._id, m._id);
});
