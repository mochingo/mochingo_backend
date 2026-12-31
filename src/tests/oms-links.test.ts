import { start, stop, call, ok, signIn, newProduct, newCustomer, newOrder, line } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import OmsCustomer from '../modules/oms/models/OmsCustomer.js';

let admin = '';
let variant = '';
before(async () => {
    await start();
    admin = (await signIn('admin')).token;
    variant = (await newProduct(admin, { initial_stock: 50 })).variant;
});
after(stop);

const shipping_address = { country: 'IN', state: 'Karnataka', city: 'Bengaluru', address: '8 Residency Road', postal_code: '560025' };

test('orders go to the shipping address when the customer has one', async () => {
    const same = await newCustomer(admin);
    assert.equal(same.shipping_address, null);
    assert.equal((await newOrder(admin, [line(variant)], { customer: same._id })).delivery_address.city, 'Kochi');

    const c = await newCustomer(admin, { shipping_address });
    assert.deepEqual(c.shipping_address, shipping_address);
    const first = await newOrder(admin, [line(variant)], { customer: c._id });
    assert.deepEqual(first.delivery_address, shipping_address);
    const other = { ...shipping_address, city: 'Mysuru' };
    assert.equal((await newOrder(admin, [line(variant)], { customer: c._id, delivery_address: other })).delivery_address.city, 'Mysuru');

    // Other changes leave it alone; null means "same" again. Orders keep theirs.
    assert.equal((await ok('PATCH', `/customers/${c._id}`, admin, { notes: 'VIP' })).shipping_address.city, 'Bengaluru');
    assert.equal((await ok('PATCH', `/customers/${c._id}`, admin, { shipping_address: null })).shipping_address, null);
    assert.equal((await newOrder(admin, [line(variant)], { customer: c._id })).delivery_address.city, 'Kochi');
    assert.equal((await ok('GET', `/orders/${first._id}`, admin)).delivery_address.city, 'Bengaluru');

    // Saved before this existed.
    await OmsCustomer.collection.updateOne({ name: same.name }, { $unset: { shipping_address: '' } });
    assert.equal((await newOrder(admin, [line(variant)], { customer: same._id })).delivery_address.city, 'Kochi');
});

test('a wrong shipping address is reported under its own field', async () => {
    const c = await newCustomer(admin);
    const send = (a: unknown) => call('PATCH', `/customers/${c._id}`, admin, { shipping_address: a });
    assert.equal((await send({ ...shipping_address, city: '' })).data[0].field, 'shipping_address.city');
    const pin = await send({ ...shipping_address, postal_code: '' });
    assert.equal(pin.status, 422);
    assert.equal(pin.data.field, 'shipping_address.postal_code');
});

test('links belong to a product, on standard orders too', async () => {
    const links = [{ type: 'instagram', url: 'instagram.com/aroma' }, { type: 'whatsapp', url: 'https://wa.me/919876543210' }];
    const o = await newOrder(admin, [line(variant, 1, 100, { links }), line(variant)]);
    assert.equal(o.is_custom, false);
    assert.deepEqual(o.items[0].links, [{ type: 'instagram', url: 'https://instagram.com/aroma' }, links[1]]);
    assert.deepEqual(o.items[1].links, []);
    const packer = (await signIn('packing_staff')).token;
    const seen = (await ok('GET', '/orders?queue=to_pack', packer)).items.find((x: any) => x._id === o._id);
    assert.equal(seen.items[0].links.length, 2);

    const items = [{ _id: o.items[0]._id, variant, quantity: 1, unit_price: 100, links: [links[1]] }];
    const edited = await ok('PATCH', `/orders/${o._id}`, admin, { items, final_product_amount: 100 });
    assert.deepEqual(edited.items[0].links, [links[1]]);
    assert.ok(edited.activity.some((l: any) => l.action === 'order.updated'));

    const bad = async (link: unknown) => call('POST', '/orders', admin, { customer: o.customer, currency: 'INR', items: [line(variant, 1, 1, { links: [link] })] });
    for (const link of [{ type: 'instagram', url: 'javascript:alert(1)' }, { type: 'instagram', url: '' }, { type: 'instagram', url: 'aroma' }]) {
        const res = await bad(link);
        assert.equal(res.status, 422);
        assert.equal(res.data[0].field, 'items.0.links.0.url');
    }
    assert.equal((await bad({ type: 'tiktok', url: 'https://a.com' })).status, 422);
});
