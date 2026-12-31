import { call, newCustomer, newOrder, newProduct, line, move, ok, PASSWORD, signIn, start, stop } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { signToken } from '../utils/token.util.js';
import OmsActivityLog from '../modules/oms/models/OmsActivityLog.js';
import { nextStatuses } from '../modules/oms/constants/order.constants.js';

before(start);
after(stop);

test('sign-in: wrong password, secrets never returned, refresh rotates, logout ends the session', async () => {
    const u = await signIn('admin');
    assert.equal((await call('POST', '/auth/login', undefined, { email: u.email, password: 'nope' })).status, 401);
    assert.equal((await call('GET', '/orders')).status, 401);
    const login = await call('POST', '/auth/login', undefined, { email: u.email.toUpperCase(), password: PASSWORD });
    assert.equal(login.status, 200);
    assert.ok(!/password_hash|token_hash/.test(JSON.stringify(login.body)));
    const setCookie = login.headers.get('set-cookie')!;
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Path=\/api\/v1\/oms\/auth/);
    const cookie = setCookie.split(';')[0];
    const again = await call('POST', '/auth/refresh', undefined, {}, { Cookie: cookie });
    assert.equal(again.status, 200);
    const rotated = again.headers.get('set-cookie')!.split(';')[0];
    assert.notEqual(rotated, cookie);
    assert.equal((await call('POST', '/auth/logout', undefined, {}, { Cookie: rotated })).status, 200);
    assert.equal((await call('GET', '/auth/me', again.data.access_token)).status, 401, 'access token dies with the session');
    assert.equal((await call('POST', '/auth/refresh', undefined, {}, { Cookie: rotated })).status, 401);
});

test('two tabs refreshing at once both stay signed in', async () => {
    const u = await signIn('admin');
    const both = await Promise.all([1, 2].map(() => call('POST', '/auth/refresh', undefined, {}, { Cookie: u.cookie })));
    assert.deepEqual(both.map((r) => r.status), [200, 200]);
});

test('OMS and existing Mochingo tokens do not work on each other', async () => {
    const u = await signIn('admin');
    const portal = signToken({ id: u.id, email: u.email, role: 'super_admin' });
    assert.equal((await call('GET', '/orders', portal)).status, 401);
    assert.equal((await call('GET', '/api/auth/me', undefined, undefined, { Cookie: `mochingo_token=${u.token}` })).status, 401);
    assert.equal((await call('GET', '/api/health')).status, 200);
});

test('too many wrong passwords are slowed down', async () => {
    const u = await signIn('packing_staff');
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await call('POST', '/auth/login', undefined, { email: u.email, password: 'wrong' })).status;
    assert.equal(last, 429);
});

test('admin creates an employee, who must choose a password before doing anything', async () => {
    const admin = await signIn('admin');
    const body = { name: 'Asha', email: 'asha@example.com', role: 'order_manager', password: PASSWORD, granted_permissions: ['activity.view'], revoked_permissions: ['payments.view'] };
    assert.equal((await call('POST', '/users', admin.token, { ...body, password: 'short' })).status, 422);
    const created = await ok('POST', '/users', admin.token, body);
    assert.equal((await call('POST', '/users', admin.token, body)).status, 409);
    const login = await call('POST', '/auth/login', undefined, { email: body.email, password: PASSWORD });
    assert.equal(login.data.user.must_change_password, true);
    assert.equal((await call('GET', '/customers', login.data.access_token)).body.data.code, 'PASSWORD_CHANGE_REQUIRED');
    await ok('POST', '/auth/change-password', login.data.access_token, { current_password: PASSWORD, new_password: 'Another-pass-2' });
    assert.equal((await call('GET', '/customers', login.data.access_token)).status, 200);
    assert.equal((await call('GET', '/activity-logs', login.data.access_token)).status, 200, 'extra permission given at creation');
    assert.equal((await call('GET', '/payments', login.data.access_token)).status, 403, 'permission removed at creation');
    await ok('PATCH', `/users/${created.id}`, admin.token, { is_active: false });
    assert.equal((await call('GET', '/customers', login.data.access_token)).status, 401, 'deactivation is immediate');
    assert.equal((await call('POST', '/auth/login', undefined, { email: body.email, password: 'Another-pass-2' })).status, 403);
});

test('roles are enforced on the server', async () => {
    const [admin, manager, packer] = [await signIn('admin'), await signIn('order_manager'), await signIn('packing_staff')];
    for (const path of ['/customers', '/products', '/payments', '/inventory', '/dashboard', '/users', '/activity-logs', '/reports/sales', '/reports/orders']) {
        assert.equal((await call('GET', path, packer.token)).status, 403, `packer ${path}`);
    }
    for (const [path, status] of [['/users', 403], ['/reports/sales', 403], ['/reports/shipping', 403], ['/reports/orders', 200], ['/activity-logs', 403]] as const) {
        assert.equal((await call('GET', path, manager.token)).status, status, `manager ${path}`);
    }
    assert.equal((await call('POST', '/products', manager.token, {})).status, 403);
    assert.equal((await call('PATCH', '/settings', manager.token, { allow_overpayment: true })).status, 403);
    assert.equal((await call('POST', '/users', manager.token, {})).status, 403);

    // Role edits and personal exceptions apply on the next request.
    await ok('PATCH', `/users/${manager.id}`, admin.token, { granted_permissions: ['reports.sales'], revoked_permissions: ['reports.orders'] });
    assert.equal((await call('GET', '/reports/sales', manager.token)).status, 200);
    assert.equal((await call('GET', '/reports/orders', manager.token)).status, 403);
    const { roles } = await ok('GET', '/users/roles', admin.token);
    const perms = roles.find((r: any) => r.key === 'packing_staff').permissions;
    await ok('PUT', '/users/roles/packing_staff', admin.token, { permissions: [...perms, 'inventory.view'] });
    assert.equal((await call('GET', '/inventory', packer.token)).status, 200);
    await ok('PUT', '/users/roles/packing_staff', admin.token, { permissions: perms });
    assert.equal((await call('PUT', '/users/roles/admin', admin.token, { permissions: [] })).status, 400);
    assert.equal((await call('PATCH', `/users/${admin.id}`, admin.token, { is_active: false })).status, 400);
});

test('packing staff see only their orders, without prices, and can only pack', async () => {
    const [admin, packer, other] = [await signIn('admin'), await signIn('packing_staff'), await signIn('packing_staff')];
    const p = await newProduct(admin.token);
    const standard = await newOrder(admin.token, [line(p.variant)], { payments: [{ amount: 50, method: 'upi' }], internal_notes: 'secret note' });
    const custom = await newOrder(admin.token, [line(p.variant)], { is_custom: true });
    const theirs = await newOrder(admin.token, [line(p.variant)], { assigned_to: other.id });
    const list = await ok('GET', '/orders', packer.token);
    assert.deepEqual(list.items.map((o: any) => o._id), [standard._id]);
    const seen = await ok('GET', `/orders/${standard._id}`, packer.token);
    assert.ok(!/unit_price|total_amount|balance|payment_status|secret note|actual_expense|"amount"/.test(JSON.stringify(seen)), JSON.stringify(seen));
    assert.equal((await call('GET', `/orders/${custom._id}`, packer.token)).status, 404);
    assert.equal((await call('GET', `/orders/${theirs._id}`, packer.token)).status, 404);
    assert.equal((await move(packer.token, theirs._id, 'packing')).status, 404);
    assert.equal((await move(packer.token, standard._id, 'cancelled')).status, 403);
    assert.equal((await move(packer.token, standard._id, 'packing')).status, 200);
    await ok('POST', `/orders/${standard._id}/packing-notes`, packer.token, { text: 'Bubble wrap used' });
    assert.equal((await move(packer.token, standard._id, 'packed')).status, 200);
    assert.equal((await move(packer.token, standard._id, 'shipped')).status, 403);
    assert.equal((await call('GET', '/orders?sort=total', packer.token)).status, 400, 'cannot infer prices by sorting');
});

test('activity log records actions and refuses changes', async () => {
    const admin = await signIn('admin');
    const c = await newCustomer(admin.token);
    await ok('PATCH', `/customers/${c._id}`, admin.token, { city: 'Thrissur' });
    const logs = await ok('GET', `/activity-logs?entity_id=${c._id}`, admin.token);
    assert.deepEqual(logs.items.map((l: any) => l.action), ['customer.updated', 'customer.created']);
    assert.deepEqual(logs.items[0].changes.city, { from: 'Kochi', to: 'Thrissur' });
    assert.equal(logs.items[0].employee, admin.id);
    await assert.rejects(OmsActivityLog.updateOne({ _id: logs.items[0]._id }, { action: 'x' }).exec());
    await assert.rejects(OmsActivityLog.deleteMany({}).exec());
});

test('bad input gives clean errors', async () => {
    const admin = await signIn('admin');
    assert.equal((await call('GET', '/orders/not-an-id', admin.token)).status, 404);
    assert.equal((await call('POST', '/auth/login', undefined, { email: { $ne: null }, password: { $ne: null } })).status, 422);
    assert.equal((await call('GET', '/reports/constructor', admin.token)).status, 404);
    assert.equal((await call('GET', '/nope', admin.token)).status, 404);
    assert.deepEqual(nextStatuses('order_created', true), ['customising', 'cancelled']);
});
