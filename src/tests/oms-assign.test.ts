import { start, stop, call, ok, signIn, newProduct, newOrder, line } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

before(start);
after(stop);

test('a new order belongs to whoever takes it, and packing staff still see it', async () => {
    const admin = await signIn('admin');
    const { variant } = await newProduct(admin.token, { initial_stock: 50 });
    const taker = await signIn('order_manager', { revoked_permissions: ['orders.assign'] });
    const packer = await signIn('packing_staff');
    const other = await signIn('packing_staff');
    const items = [line(variant)];
    const seen = async (token: string) => (await ok('GET', '/orders?queue=to_pack&limit=100', token)).items.map((o: any) => o._id) as string[];

    const mine = await newOrder(taker.token, items);
    assert.equal(mine.assigned_to, taker.id);
    assert.equal(mine.created_by_name, mine.assigned_to_name);
    assert.equal((await newOrder(taker.token, items, { assigned_to: taker.id })).assigned_to, taker.id);
    assert.equal((await ok('GET', '/orders?assigned_to=me', taker.token)).total, 2);

    // Not everybody may give an order to somebody else.
    assert.equal((await call('POST', '/orders', taker.token, { customer: mine.customer, currency: 'INR', items, assigned_to: packer.id })).status, 403);
    assert.equal((await newOrder(admin.token, items, { assigned_to: null })).assigned_to, null);

    assert.ok((await seen(packer.token)).includes(mine._id));
    assert.equal((await call('GET', `/orders/${mine._id}`, packer.token)).status, 200);
    assert.ok((await ok('GET', '/notifications', packer.token)).find((n: any) => n.key === 'to_pack').count >= 1);

    await ok('POST', `/orders/${mine._id}/assign`, admin.token, { user: other.id });
    assert.ok(!(await seen(packer.token)).includes(mine._id));
    assert.equal((await call('GET', `/orders/${mine._id}`, packer.token)).status, 404);
    assert.ok((await seen(other.token)).includes(mine._id));

    // A custom order is not theirs until it reaches packing.
    const custom = await newOrder(taker.token, items, { is_custom: true });
    assert.equal((await call('GET', `/orders/${custom._id}`, packer.token)).status, 404);
});

test('dashboard and reports count these orders for limited staff', async () => {
    const admin = await signIn('admin');
    const { variant } = await newProduct(admin.token, { initial_stock: 5 });
    const limited = await signIn('packing_staff', { granted_permissions: ['dashboard.view'] });
    const before = (await ok('GET', '/dashboard', limited.token)).orders.to_pack;
    await newOrder(admin.token, [line(variant)]);
    assert.equal((await ok('GET', '/dashboard', limited.token)).orders.to_pack, before + 1);
});
