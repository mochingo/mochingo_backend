import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, line, newCustomer, newOrder, newProduct, ok, signIn, start, stockOf, stop } from './oms-helpers.js';
import { OmsFile } from '../modules/oms/models/OmsMeta.js';
import OmsOrder from '../modules/oms/models/OmsOrder.js';
import { fileRepository } from '../modules/oms/repositories/meta.repository.js';

let admin: string;
before(async () => { await start(); admin = (await signIn('admin')).token; });
after(stop);

const upload = async (token: string) => {
    const form = new FormData();
    form.append('purpose', 'order');
    form.append('file', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' }), 'logo.png');
    return (await ok('POST', '/files', token, form)).id as string;
};

test('an order can be kept with only a WhatsApp number and finished later', async () => {
    const p = await newProduct(admin);
    assert.equal((await call('POST', '/order-drafts', admin, { form: {} })).data.field, 'who');
    const kept = await ok('POST', '/order-drafts', admin, { request_id: 'form-draft-1', whatsapp: '9876511111', form: { who: 'new', person: { whatsapp: '+919876511111' }, items: [] } });
    assert.equal(kept.whatsapp, '+919876511111');
    // The same form once more changes it instead of keeping it twice.
    assert.equal((await ok('POST', '/order-drafts', admin, { request_id: 'form-draft-1', whatsapp: '9876511111', name: 'Ravi', form: { who: 'new' } }))._id, kept._id);
    const list = await ok('GET', '/order-drafts', admin);
    assert.deepEqual(list.map((d: any) => [d._id, d.name, d.form.who]), [[kept._id, 'Ravi', 'new']]);
    assert.equal((await ok('GET', '/orders', admin)).total, 0);
    assert.equal((await ok('GET', '/notifications', admin)).find((n: any) => n.key === 'incomplete').count, 1);
    await ok('PUT', `/order-drafts/${kept._id}`, admin, { whatsapp: '9876511111', variants: [p.variant], form: { who: 'new', note: 'address tomorrow' } });
    assert.equal((await ok('GET', `/order-drafts/${kept._id}`, admin)).form.note, 'address tomorrow');

    const c = await newCustomer(admin, { whatsapp: '9876511111' });
    const body = { customer: c._id, currency: 'INR', items: [line(p.variant)], draft: kept._id, allow_same: false };
    // Pressed twice at the same moment: still one order. Its own unfinished copy is no "same order".
    const [a, b] = await Promise.all([ok('POST', '/orders', admin, body), ok('POST', '/orders', admin, body)]);
    assert.equal(a._id, b._id);
    assert.equal(await OmsOrder.countDocuments({ customer: c._id }), 1);
    assert.equal((await ok('GET', '/order-drafts', admin)).length, 0);
    assert.equal((await call('GET', `/order-drafts/${kept._id}`, admin)).status, 404);
    const other = (await signIn('order_manager')).token;
    const late = await call('POST', '/orders', other, { ...body, allow_same: true });
    assert.equal(late.status, 409);
    assert.match(late.body.message, new RegExp(a.order_number));
    assert.equal(await stockOf(admin, p._id), 10);
});

test('unfinished orders follow the rights of the employee', async () => {
    const own = { revoked_permissions: ['orders.view_all'] };
    const [one, two, packer] = [await signIn('order_manager', own), await signIn('order_manager', own), await signIn('packing_staff')];
    const mine = await ok('POST', '/order-drafts', one.token, { name: 'Mine', form: {} });
    assert.equal((await ok('GET', '/order-drafts', one.token)).length, 1);
    assert.equal((await ok('GET', '/order-drafts', two.token)).length, 0);
    for (const [method, body] of [['GET'], ['PUT', { name: 'x', form: {} }], ['DELETE']] as [string, unknown?][]) assert.equal((await call(method, `/order-drafts/${mine._id}`, two.token, body)).status, 404);
    assert.equal((await call('GET', '/order-drafts', packer.token)).status, 403);
    assert.equal((await ok('GET', '/notifications', packer.token)).some((n: any) => n.key === 'incomplete'), false);
    assert.equal((await ok('GET', '/order-drafts', admin)).length, 1);
    await ok('DELETE', `/order-drafts/${mine._id}`, admin);
    assert.equal((await ok('GET', '/order-drafts', one.token)).length, 0);
});

test('files of an unfinished order are kept, and somebody else can finish it', async () => {
    const taker = await signIn('order_manager', { revoked_permissions: ['orders.view_all'] });
    const stranger = await signIn('order_manager', { revoked_permissions: ['orders.view_all'] });
    const [first, second] = [await upload(taker.token), await upload(taker.token)];
    const draft = await ok('POST', '/order-drafts', taker.token, { name: 'With files', files: [first, second], form: {} });
    await OmsFile.collection.updateMany({}, { $set: { created_at: new Date(Date.now() - 5 * 86_400_000) } });
    const waiting = async () => (await fileRepository.abandoned(new Date(Date.now() - 86_400_000))).map((f) => String(f._id));
    assert.deepEqual(await waiting(), []);
    await ok('DELETE', `/files/${first}`, taker.token); // taken out of the form, but not saved yet
    assert.equal((await call('GET', `/files/${first}`, admin)).status, 200);
    assert.equal((await call('GET', `/files/${first}`, stranger.token)).status, 404);
    const p = await newProduct(admin);
    const order = await newOrder(admin, [line(p.variant, 1, 100, { files: [first] })], { draft: draft._id });
    assert.deepEqual(order.files.map((f: any) => f.id), [first]);
    assert.deepEqual(await waiting(), [second]);
});

test('the same order twice is noticed before it is saved', async () => {
    const [p, q] = [await newProduct(admin), await newProduct(admin)];
    const c = await newCustomer(admin);
    const send = (extra: object = {}) => call('POST', '/orders', admin, { customer: c._id, currency: 'INR', items: [line(p.variant)], allow_same: false, ...extra });
    const first = await send();
    assert.equal(first.status, 201);
    const again = await send();
    assert.equal(again.status, 409);
    assert.equal(again.data.code, 'SAME_ORDER');
    assert.deepEqual([again.data.same[0].order_number, again.data.same[0].id, again.data.same[0].products], [first.data.order_number, first.data._id, [p.name]]);
    assert.equal((await send({ items: [line(q.variant)] })).status, 201);
    assert.equal((await send({ allow_same: true })).status, 201);

    const look = (query: string, token = admin) => ok('GET', `/orders/same?${query}`, token);
    assert.equal((await look(`whatsapp=${encodeURIComponent(c.whatsapp)}&variants=${q.variant}`)).length, 1);
    assert.equal((await look(`customer=${c._id}`)).length, 0);
    assert.equal((await look('whatsapp=98&variants=')).length, 0);
    assert.equal((await call('GET', '/orders/same?variants=nope', admin)).status, 422);
    // Somebody who may not open the order is warned too, without a way in.
    const packer = await signIn('order_manager', { revoked_permissions: ['orders.view_all'] });
    await ok('POST', `/orders/${first.data._id}/assign`, admin, { user: (await signIn('packing_staff')).id });
    const seen = (await look(`customer=${c._id}&variants=${p.variant}`, packer.token)).find((x: any) => x.order_number === first.data.order_number);
    assert.equal(seen.id, null);

    // Old, cancelled and unfinished ones.
    await OmsOrder.collection.updateMany({}, { $set: { created_at: new Date(Date.now() - 3 * 86_400_000) } }); // past the model, which never changes it
    assert.equal((await look(`customer=${c._id}&variants=${p.variant}`)).length, 0);
    const last = await send();
    assert.equal(last.status, 201);
    await ok('POST', `/orders/${last.data._id}/status`, admin, { status: 'cancelled', remarks: 'Wrong one' });
    const draft = await ok('POST', '/order-drafts', admin, { customer: c._id, form: {} });
    const found = await look(`customer=${c._id}&variants=${p.variant}`);
    assert.deepEqual(found.map((x: any) => [x.kind, x.id]), [['draft', draft._id]]);
    assert.equal((await look(`customer=${c._id}&variants=${p.variant}&draft=${draft._id}`)).length, 0);
});
