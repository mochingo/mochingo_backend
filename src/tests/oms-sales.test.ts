import { call, line, mustMove, newOrder, newProduct, ok, signIn, start, stop } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

let admin: Awaited<ReturnType<typeof signIn>>;
let variant = '';
before(async () => {
    await start();
    admin = await signIn('admin');
    ({ variant } = await newProduct(admin.token, { initial_stock: 500 }));
});
after(stop);

test('only an admin keeps the lists, and only people who may see earnings see percentages', async () => {
    const manager = await signIn('order_manager');
    const anu = await ok('POST', '/sales-persons', admin.token, { name: 'Anu List', incentive_percent: 8 });
    assert.equal(anu.incentive_percent, 8);
    assert.equal((await call('POST', '/sales-persons', admin.token, { name: ' anu  LIST ', incentive_percent: 5 })).status, 409);
    for (const incentive_percent of [-1, 101, undefined]) assert.equal((await call('POST', '/sales-persons', admin.token, { name: 'Wrong', incentive_percent })).status, 422);
    for (const [method, path, body] of [['POST', '/sales-persons', { name: 'Me', incentive_percent: 100 }], ['PATCH', `/sales-persons/${anu._id}`, { incentive_percent: 100 }], ['POST', '/order-sources', { name: 'Mine' }]] as const) {
        assert.equal((await call(method, path, manager.token, body)).status, 403);
    }
    const source = await ok('POST', '/order-sources', admin.token, { name: 'Meta ads' });
    const seen = (await ok('GET', '/sales-persons', manager.token)).find((p: any) => p._id === anu._id);
    assert.deepEqual([seen.name, 'incentive_percent' in seen], ['Anu List', false]);

    const o = await newOrder(manager.token, [line(variant, 1, 1000)], { sales_person: anu._id, source: source._id });
    assert.deepEqual([o.sales_person_name, o.source_name, 'incentive_percent' in o, 'incentive_amount' in o], ['Anu List', 'Meta ads', false, false]);
    assert.ok(!('incentive_amount' in (await ok('GET', '/orders', manager.token)).items[0]));
    assert.equal((await call('GET', '/reports/incentives', manager.token)).status, 403);
    assert.equal((await ok('GET', `/orders?source=${source._id}`, manager.token)).total, 1);
    assert.equal((await ok('GET', `/orders?sales_person=${anu._id}`, manager.token)).total, 1);

    // A corrected name shows on old orders. A switched-off entry stays there and cannot be chosen again.
    await ok('PATCH', `/order-sources/${source._id}`, admin.token, { name: 'Meta Ads', is_active: false });
    assert.equal((await ok('GET', `/orders/${o._id}`, manager.token)).source_name, 'Meta Ads');
    const refused = await call('POST', '/orders', manager.token, { customer: o.customer, currency: 'INR', items: [line(variant)], source: source._id });
    assert.deepEqual([refused.status, refused.data.field], [400, 'source']);
    await ok('PATCH', `/orders/${o._id}`, manager.token, { source: source._id, sales_person: anu._id });
});

test('earnings: product amount after discount, percentage of the day, no cancelled orders', async () => {
    const [ben, cia] = [await ok('POST', '/sales-persons', admin.token, { name: 'Ben', incentive_percent: 10 }), await ok('POST', '/sales-persons', admin.token, { name: 'Cia', incentive_percent: 7.5 })];
    const report = async (query = '') => ok('GET', `/reports/incentives${query}`, admin.token);
    const of = async (name: string) => (await report()).items.find((r: any) => r.person === name);

    const o = await newOrder(admin.token, [line(variant, 2, 500)], { sales_person: ben._id, final_product_amount: 899.9, shipping_charged: 80 });
    assert.deepEqual([o.incentive_percent, o.incentive_amount], [10, 89.99]);
    await ok('PATCH', `/sales-persons/${ben._id}`, admin.token, { incentive_percent: 20 });
    // A new percentage is for new orders. Editing an old one keeps its own.
    const edited = await ok('PATCH', `/orders/${o._id}`, admin.token, { final_product_amount: 1000, sales_person: ben._id });
    assert.deepEqual([edited.incentive_percent, edited.incentive_amount], [10, 100]);
    await newOrder(admin.token, [line(variant, 1, 100)], { sales_person: ben._id });
    const gone = await newOrder(admin.token, [line(variant, 1, 5000)], { sales_person: ben._id });
    await mustMove(admin.token, gone._id, 'cancelled');
    await newOrder(admin.token, [line(variant, 1, 100)], { sales_person: ben._id, currency: 'AED' });
    const rows = (await report('?search=ben')).items;
    const inr = rows.find((r: any) => r.currency === 'INR');
    assert.deepEqual([rows.length, inr.orders, inr.sales, inr.incentive, inr.lowest, inr.highest], [2, 2, 1100, 120, 10, 20]);
    assert.equal((await report('?from=2020-01-01&to=2020-01-31')).total, 0);

    // The order goes to somebody else, with their percentage, but never back to nobody.
    assert.deepEqual([(await ok('PATCH', `/orders/${o._id}`, admin.token, { sales_person: cia._id })).incentive_amount, (await of('Cia')).incentive], [75, 75]);
    const nobody = await call('PATCH', `/orders/${o._id}`, admin.token, { sales_person: null });
    assert.deepEqual([nobody.status, nobody.data], [422, [{ field: 'sales_person', message: 'Choose the sales person' }]]);
    const log = (await ok('GET', `/orders/${o._id}`, admin.token)).activity.find((l: any) => l.changes.sales_person?.to === 'Cia');
    assert.equal(log.changes.sales_person.from, 'Ben');
    assert.equal((await call('GET', '/reports/incentives/export?format=csv', admin.token)).status, 200);
});

test('an order cannot be saved without a sales person and a source', async () => {
    const { customer } = await newOrder(admin.token, [line(variant)]);
    const both = [{ field: 'sales_person', message: 'Choose the sales person' }, { field: 'source', message: 'Choose the order source' }];
    for (const none of [undefined, null, '']) {
        const res = await call('POST', '/orders', admin.token, { customer, currency: 'INR', items: [line(variant)], sales_person: none, source: none });
        assert.deepEqual([res.status, res.data], [422, both]);
    }
});

test('after the parcel has left only an admin changes the sales person', async () => {
    const manager = await signIn('order_manager');
    const dia = await ok('POST', '/sales-persons', admin.token, { name: 'Dia', incentive_percent: 8 });
    const courier = await ok('POST', '/couriers', admin.token, { name: 'Sales courier' });
    const o = await newOrder(manager.token, [line(variant)]);
    assert.equal(o.editable.sales, true);
    for (const s of ['packing', 'packed']) await mustMove(manager.token, o._id, s);
    await mustMove(manager.token, o._id, 'shipped', { shipping: { courier: courier._id, tracking_id: 'SC 1', actual_expense: 0 } });
    assert.equal((await ok('GET', `/orders/${o._id}`, manager.token)).editable.sales, false);
    assert.equal((await call('PATCH', `/orders/${o._id}`, manager.token, { sales_person: dia._id })).status, 409);
    assert.equal((await ok('PATCH', `/orders/${o._id}`, admin.token, { sales_person: dia._id })).incentive_amount, 8);
});
