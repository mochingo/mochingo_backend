import { start, stop, call, ok, signIn, newOrder, newProduct, line } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

/** The forms put a message under the field the server names here, so these names are part of the API. */
let admin = '';
before(async () => {
    await start();
    admin = (await signIn('admin')).token;
});
after(stop);

const customer = { name: 'Asha Menon', whatsapp: '+919876500001', email: 'asha@example.com', type: 'individual', country: 'IN', state: 'Kerala', city: 'Kochi', address: '1 Test Road', postal_code: '682001' };

test('a checked field is named, in plain words', async () => {
    const res = await call('POST', '/customers', admin, { ...customer, name: 'A', email: 'nope', city: '' });
    assert.equal(res.status, 422);
    assert.deepEqual(res.data, [
        { field: 'name', message: 'At least 2 characters' },
        { field: 'email', message: 'Enter a valid email address' },
        { field: 'city', message: 'This is needed' },
    ]);
    assert.equal(res.body.message, 'Name: at least 2 characters');
});

test('a customer needs no email, but a wrong one is refused', async () => {
    const { email: _email, ...none } = { ...customer, whatsapp: '+919876500002' };
    const saved = await ok('POST', '/customers', admin, none);
    assert.equal(saved.email, '');
    assert.equal((await ok('POST', '/customers', admin, { ...none, whatsapp: '+919876500003', email: '' })).email, '');
    assert.equal((await ok('PATCH', `/customers/${saved._id}`, admin, { email: 'a@example.com' })).email, 'a@example.com');
    assert.equal((await ok('PATCH', `/customers/${saved._id}`, admin, { email: '' })).email, '');
    assert.equal((await call('PATCH', `/customers/${saved._id}`, admin, { email: 'nope' })).data[0].field, 'email');
    const order = await newOrder(admin, [line((await newProduct(admin)).variant)], { customer: saved._id });
    assert.equal(order.customer_snapshot.email, '');
});

test('a customer can have a business name and category', async () => {
    const saved = await ok('POST', '/customers', admin, { ...customer, whatsapp: '+919876500004', type: 'business', business_name: ' Shrishti Jewels ', business_category: 'Imitation jewels' });
    assert.equal(saved.business_name, 'Shrishti Jewels');
    assert.equal(saved.business_category, 'Imitation jewels');
    for (const search of ['shrishti', 'imitation']) assert.deepEqual((await ok('GET', `/customers?search=${search}`, admin)).items.map((c: any) => c._id), [saved._id]);
    const order = await newOrder(admin, [line((await newProduct(admin)).variant)], { customer: saved._id });
    assert.equal(order.customer_snapshot.business_name, 'Shrishti Jewels');
    assert.equal((await ok('GET', '/orders?search=shrishti', admin)).items[0].order_number, order.order_number);
    assert.equal((await ok('PATCH', `/customers/${saved._id}`, admin, { business_category: '' })).business_category, '');
    assert.equal((await call('PATCH', `/customers/${saved._id}`, admin, { business_category: 'x'.repeat(121) })).data[0].field, 'business_category');
    assert.equal((await ok('POST', '/customers', admin, { ...customer, whatsapp: '+919876500005' })).business_name, '');
});

test('a missing SKU is made from the name and never clashes', async () => {
    const category = await ok('POST', '/categories', admin, { name: 'Made' });
    const product = { name: 'Métal NFC card', category: category._id, default_price: 10, currency: 'INR', product_type: 'physical', track_stock: true };
    const first = await ok('POST', '/products', admin, product);
    assert.equal(first.sku, 'MET-NFC-CAR');
    assert.equal(first.variants[0].sku, 'MET-NFC-CAR');
    const black = { attributes: [{ name: 'Colour', value: 'Black' }] };
    const second = await ok('POST', '/products', admin, { ...product, sku: '', variants: [{ ...black, sku: '' }, { attributes: [{ name: 'Colour', value: 'Gold' }], sku: 'MET-NFC-CAR-2' }] });
    assert.equal(second.sku, 'MET-NFC-CAR-3');
    assert.deepEqual(second.variants.map((v: any) => v.sku).sort(), ['MET-NFC-CAR-2', 'MET-NFC-CAR-3-BLACK']);
    const more = await ok('POST', `/products/${second._id}/variants`, admin, black);
    assert.ok(more.variants.some((v: any) => v.sku === 'MET-NFC-CAR-3-BLACK-2'));
    assert.equal((await ok('PATCH', `/products/${first._id}`, admin, { sku: '', name: 'Other' })).sku, 'MET-NFC-CAR');
    assert.equal((await ok('POST', '/products', admin, { ...product, name: 'കാർഡ്' })).sku, 'PRD');
});

test('business rules name their field too', async () => {
    const saved = await ok('POST', '/customers', admin, customer);
    const twice = await call('POST', '/customers', admin, customer);
    assert.equal(twice.status, 409);
    assert.equal(twice.data.field, 'whatsapp');
    assert.equal(twice.data.customer_id, saved._id);
    assert.equal((await call('POST', '/customers', admin, { ...customer, whatsapp: '+9112345' })).data.field, 'whatsapp');
    assert.equal((await call('POST', '/customers', admin, { ...customer, whatsapp: '+919876500002', postal_code: '' })).data.field, 'postal_code');

    const category = await ok('POST', '/categories', admin, { name: 'Cards' });
    assert.equal((await call('POST', '/categories', admin, { name: 'cards' })).data.field, 'name');
    const product = { name: 'Card', sku: 'F-1', category: category._id, default_price: 10, currency: 'INR', product_type: 'physical', track_stock: true };
    const variant = (sku: string) => ({ sku, attributes: [{ name: 'Colour', value: sku }] });
    assert.equal((await call('POST', '/products', admin, { ...product, variants: [variant('F-2'), variant('F-2')] })).data.field, 'variants.1.sku');
    const made = await ok('POST', '/products', admin, product);
    assert.equal((await call('POST', '/products', admin, product)).data.field, 'sku');

    const order = { customer: saved._id, currency: 'INR', items: [{ variant: made.variants[0]._id, quantity: 1, unit_price: 10 }], shipping_charged: 0 };
    assert.equal((await call('POST', '/orders', admin, { ...order, order_date: '2999-01-01' })).data.field, 'order_date');
    assert.equal((await call('POST', '/orders', admin, { ...order, final_product_amount: 11 })).data.field, 'final_product_amount');
    assert.equal((await call('POST', '/orders', admin, { ...order, payments: [{ amount: 11, method: 'upi' }] })).data.field, 'amount');
    const link = await call('POST', '/orders', admin, { ...order, items: [{ ...order.items[0], customisation: { required: true, qr_url: 'not a link' } }] });
    assert.equal(link.data[0].field, 'items.0.customisation.qr_url');
    assert.match(link.data[0].message, /^Enter a valid web link/);
    assert.equal((await call('POST', '/auth/change-password', admin, { current_password: 'wrong', new_password: 'Another-pass-22' })).data.field, 'current_password');
});
