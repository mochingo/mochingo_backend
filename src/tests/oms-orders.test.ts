import { call, line, move, mustMove, newCustomer, newOrder, newProduct, ok, origin, signIn, start, stop } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import OmsOrder from '../modules/oms/models/OmsOrder.js';
import { computeTotals, paymentState } from '../modules/oms/utils/money.js';

let admin: Awaited<ReturnType<typeof signIn>>;
before(async () => {
    await start();
    admin = await signIn('admin');
});
after(stop);

test('one customer per WhatsApp number, however it is typed', async () => {
    const c = await newCustomer(admin.token, { whatsapp: '9847012345' });
    assert.equal(c.whatsapp, '+919847012345');
    for (const typed of ['+91 98470 12345', '09847012345', '0091-9847012345', '919847012345']) {
        const res = await call('POST', '/customers', admin.token, { ...c, _id: undefined, whatsapp: typed });
        assert.equal(res.status, 409, typed);
        assert.equal(res.body.data.customer_id, c._id);
    }
    const found = await ok('GET', `/customers/lookup?whatsapp=${encodeURIComponent('98470 12345')}`, admin.token);
    assert.equal(found.customer._id, c._id);
    assert.equal((await ok('GET', '/customers/lookup?whatsapp=9847099999', admin.token)).customer, null);
    const uae = await newCustomer(admin.token, { whatsapp: '+971 050 123 4567', country: 'AE', state: 'Dubai', city: 'Dubai', postal_code: '' });
    assert.equal(uae.whatsapp, '+971501234567');
    assert.equal((await call('POST', '/customers', admin.token, { ...c, _id: undefined, whatsapp: '12345' })).status, 400);
    assert.equal((await call('POST', '/customers', admin.token, { ...c, _id: undefined, whatsapp: '9847000001', postal_code: '' })).status, 422);
    const race = await Promise.all([1, 2, 3].map(() => call('POST', '/customers', admin.token, { ...c, _id: undefined, whatsapp: '9847000002' })));
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 409, 409]);
});

test('the example from the brief: 799 + 200, negotiated 699, shipping 80, two payments', async () => {
    const [a, b] = [await newProduct(admin.token), await newProduct(admin.token)];
    const o = await newOrder(admin.token, [line(a.variant, 1, 799), line(b.variant, 1, 200)], { final_product_amount: 699, shipping_charged: 80, payments: [{ amount: 300, method: 'upi', reference: 'UPI1' }] });
    assert.deepEqual([o.product_subtotal, o.discount, o.final_product_amount, o.shipping_charged, o.total_amount], [999, 300, 699, 80, 779]);
    assert.deepEqual([o.amount_paid, o.balance, o.payment_status], [300, 479, 'partially_paid']);
    assert.equal((await call('POST', '/payments', admin.token, { order: o._id, amount: 480, method: 'cash' })).status, 409);
    await ok('POST', '/payments', admin.token, { order: o._id, amount: 479, method: 'bank_transfer', request_id: 'req-12345678' });
    await ok('POST', '/payments', admin.token, { order: o._id, amount: 479, method: 'bank_transfer', request_id: 'req-12345678' });
    const paid = await ok('GET', `/orders/${o._id}`, admin.token);
    assert.deepEqual([paid.amount_paid, paid.balance, paid.payment_status, paid.payments.length], [779, 0, 'paid', 2]);
});

test('invalid prices are refused, zero discount and price override work', async () => {
    const p = await newProduct(admin.token);
    const c = await newCustomer(admin.token);
    const send = (items: unknown[], extra = {}) => call('POST', '/orders', admin.token, { customer: c._id, currency: 'INR', items, ...extra });
    assert.equal((await send([line(p.variant, 1, -5)])).status, 422);
    assert.equal((await send([line(p.variant, 0)])).status, 422);
    assert.equal((await send([line(p.variant, 1, 100)], { final_product_amount: 101 })).status, 400);
    assert.equal((await send([line(p.variant, 1, 100)], { shipping_charged: -1 })).status, 422);
    assert.equal((await send([])).status, 422);
    assert.equal((await send([line(p.variant)], { payments: [{ amount: 10, method: 'cod' }] })).status, 422, 'no cash on delivery');
    const o = (await send([line(p.variant, 3, 33.33)])).data;
    assert.deepEqual([o.product_subtotal, o.discount, o.total_amount], [99.99, 0, 99.99]);
    assert.equal(computeTotals('KWD', [{ quantity: 3, unit_price: 0.105 }], null, 0).total_amount, 0.315);
    assert.equal(computeTotals('INR', [{ quantity: 1, unit_price: 1.005 }, { quantity: 1, unit_price: 0.1 }, { quantity: 1, unit_price: 0.2 }], null, 0).product_subtotal, 1.31);
    assert.deepEqual(paymentState('INR', 100, 120), { balance: -20, payment_status: 'overpaid' });
});

test('order numbers are sequential and unique when orders are created at the same time', async () => {
    const p = await newProduct(admin.token);
    const c = await newCustomer(admin.token);
    const orders = await Promise.all(Array.from({ length: 15 }, () => newOrder(admin.token, [line(p.variant)], { customer: c._id })));
    const numbers = orders.map((o) => Number(o.order_number.slice(4))).sort((a, b) => a - b);
    assert.equal(new Set(numbers).size, 15);
    assert.equal(numbers[14] - numbers[0], 14);
    assert.match(orders[0].order_number, /^MCH-\d{4,}$/);
    const body = { customer: c._id, currency: 'INR', items: [line(p.variant)], request_id: 'same-form-1' };
    const twice = await Promise.all([1, 2].map(() => call('POST', '/orders', admin.token, body)));
    assert.equal(twice[0].data._id, twice[1].data._id, 'a double click makes one order');
    assert.equal(await OmsOrder.countDocuments({ request_id: 'same-form-1' }), 1);
});

test('orders keep their own copy of names, prices and address', async () => {
    const p = await newProduct(admin.token);
    const c = await newCustomer(admin.token);
    const o = await newOrder(admin.token, [line(p.variant, 1, 500)], { customer: c._id });
    await ok('PATCH', `/customers/${c._id}`, admin.token, { address: 'New street 9', city: 'Delhi' });
    await ok('PATCH', `/products/${p._id}`, admin.token, { name: 'Renamed', default_price: 1, sku: 'RENAMED-1' });
    const same = await ok('GET', `/orders/${o._id}`, admin.token);
    assert.equal(same.delivery_address.city, 'Kochi');
    assert.equal(same.items[0].product_name, p.name);
    assert.equal(same.items[0].unit_price, 500);
    assert.equal(same.items[0].sku, p.sku);
    assert.equal((await ok('GET', `/products/${p._id}`, admin.token)).variants[0].sku, 'RENAMED-1');
});

test('editing an order recalculates totals and keeps payments', async () => {
    const p = await newProduct(admin.token);
    const o = await newOrder(admin.token, [line(p.variant, 1, 100)], { payments: [{ amount: 100, method: 'cash' }] });
    assert.equal((await call('PATCH', `/orders/${o._id}`, admin.token, { items: [line(p.variant, 2, 100)] })).status, 422, 'final amount must be confirmed');
    const up = await ok('PATCH', `/orders/${o._id}`, admin.token, { items: [{ ...line(p.variant, 2, 100), _id: o.items[0]._id }], final_product_amount: 180, shipping_charged: 40 });
    assert.deepEqual([up.total_amount, up.discount, up.balance, up.payment_status, up.items[0]._id], [220, 20, 120, 'partially_paid', o.items[0]._id]);
    const down = await ok('PATCH', `/orders/${o._id}`, admin.token, { final_product_amount: 50, shipping_charged: 0 });
    assert.deepEqual([down.payment_status, down.balance], ['overpaid', -50]);
});

test('payment corrections and reversals keep the full history', async () => {
    const p = await newProduct(admin.token);
    const manager = await signIn('order_manager');
    const o = await newOrder(admin.token, [line(p.variant, 1, 500)], { payments: [{ amount: 500, method: 'upi', reference: 'A' }] });
    const [first] = o.payments;
    assert.equal((await call('POST', `/payments/${first._id}/reverse`, manager.token, { reason: 'nope' })).status, 403);
    await ok('POST', `/payments/${first._id}/correct`, admin.token, { amount: 450, reason: 'Typed the wrong amount' });
    let now = await ok('GET', `/orders/${o._id}`, admin.token);
    assert.deepEqual([now.amount_paid, now.balance, now.payments.length], [450, 50, 2]);
    const [old, fresh] = [now.payments.find((x: any) => x.status === 'reversed'), now.payments.find((x: any) => x.status === 'successful')];
    assert.equal(old.amount, 500);
    assert.equal(fresh.corrects, old._id);
    assert.equal(fresh.reference, 'A');
    assert.equal((await call('POST', `/payments/${old._id}/reverse`, admin.token, { reason: 'again' })).status, 409);
    await ok('POST', `/payments/${fresh._id}/reverse`, admin.token, { reason: 'Bounced' });
    now = await ok('GET', `/orders/${o._id}`, admin.token);
    assert.deepEqual([now.payment_status, now.balance, now.payments.length], ['unpaid', 500, 2]);
    const race = await Promise.all([1, 2, 3].map(() => call('POST', '/payments', admin.token, { order: o._id, amount: 400, method: 'cash' })));
    assert.deepEqual(race.map((r) => r.status).sort(), [201, 409, 409], 'the last balance can be taken once');
});

test('custom orders: customisation data, file upload and access control', async () => {
    const p = await newProduct(admin.token);
    const [packer, other] = [await signIn('packing_staff'), await signIn('packing_staff')];
    const upload = (name: string, bytes: Buffer, token = admin.token) => {
        const form = new FormData();
        form.append('purpose', 'order');
        form.append('file', new Blob([new Uint8Array(bytes)]), name);
        return call('POST', '/files', token, form);
    };
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
    const logo = await upload('ലോഗോ.png', png);
    assert.equal(logo.status, 201, JSON.stringify(logo.body));
    assert.equal(logo.data.name, 'ലോഗോ.png');
    assert.equal((await upload('evil.png', Buffer.from('<script>alert(1)</script>'))).status, 400);
    assert.equal((await upload('run.exe', png)).status, 400);
    assert.equal((await upload('big.png', Buffer.concat([png, Buffer.alloc(16 * 1024 * 1024)]))).status, 400);
    assert.equal((await upload('x.png', png, packer.token)).status, 403);
    assert.equal((await upload('art.pdf', Buffer.from('%PDF-1.7 test file'))).status, 201);

    const o = await newOrder(admin.token, [line(p.variant), line(p.variant, 2, 100, {
        customisation: { required: true, type: 'Logo print', customer_text: 'Cafe Aroma', qr_url: 'cafearoma.in/menu', instagram_url: 'https://instagram.com/aroma' }, files: [logo.data.id],
    })]);
    assert.equal(o.is_custom, true, 'a customised product makes the order custom');
    assert.equal(o.items[1].customisation.qr_url, 'https://cafearoma.in/menu');
    assert.deepEqual(o.files.map((f: any) => f.id), [logo.data.id]);
    assert.equal((await call('POST', '/orders', admin.token, { customer: o.customer, currency: 'INR', items: [line(p.variant, 1, 1, { customisation: { required: true, qr_url: 'javascript:alert(1)' } })] })).status, 422);

    const get = (token: string) => fetch(`${origin()}/api/v1/oms/files/${logo.data.id}`, { headers: { Authorization: `Bearer ${token}` } });
    const mine = await get(admin.token);
    assert.equal(Buffer.compare(Buffer.from(await mine.arrayBuffer()), png), 0);
    assert.equal(mine.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await get(packer.token)).status, 404);
    await ok('POST', `/orders/${o._id}/assign`, admin.token, { user: packer.id });
    assert.equal((await get(packer.token)).status, 200);
    assert.equal((await get(other.token)).status, 404);
    const stolen = await call('POST', '/orders', admin.token, { customer: o.customer, currency: 'INR', items: [line(p.variant, 1, 1, { files: [logo.data.id] })] });
    assert.equal(stolen.status, 400, 'a file cannot be linked to a second order');
});

test('workflow: custom goes through customising, invalid jumps need an admin override with a reason', async () => {
    const p = await newProduct(admin.token);
    const manager = await signIn('order_manager');
    const custom = await newOrder(manager.token, [line(p.variant)], { is_custom: true });
    assert.equal((await move(manager.token, custom._id, 'packing')).status, 409);
    await mustMove(manager.token, custom._id, 'customising');
    await mustMove(manager.token, custom._id, 'packing');
    const standard = await newOrder(manager.token, [line(p.variant)]);
    assert.equal((await move(manager.token, standard._id, 'customising')).status, 409);
    assert.equal((await move(manager.token, standard._id, 'delivered', { override: true, remarks: 'please' })).status, 409);
    assert.equal((await move(admin.token, standard._id, 'packed')).status, 409);
    assert.equal((await move(admin.token, standard._id, 'packed', { override: true })).status, 422);
    const packed = await mustMove(admin.token, standard._id, 'packed', { override: true, remarks: 'Packed yesterday' });
    const last = packed.status_history.at(-1);
    assert.deepEqual([last.from, last.to, last.override, last.remarks], ['order_created', 'packed', true, 'Packed yesterday']);
    assert.equal((await move(admin.token, standard._id, 'returned', { override: true, remarks: 'nothing left yet' })).status, 409);
    assert.equal((await call('PATCH', `/orders/${standard._id}`, admin.token, { items: [line(p.variant)], final_product_amount: 1 })).status, 409, 'packed items are fixed');
});
