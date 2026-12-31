import { call, line, mustMove, newCustomer, newOrder, newProduct, ok, origin, signIn, start, stockOf, stop } from './oms-helpers.js';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { consolidate } from '../modules/oms/services/report.service.js';
import { dateRange, today } from '../modules/oms/utils/dates.js';
import { toCsv } from '../modules/oms/utils/spreadsheet.js';

/** Reads one entry the way a spreadsheet program does: through the ZIP directory. */
const unzip = (zip: Buffer, name: string): string => {
    let at = zip.readUInt32LE(zip.length - 6);
    while (zip.readUInt32LE(at) === 0x02014b50) {
        const [size, len] = [zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28)];
        if (zip.subarray(at + 46, at + 46 + len).toString() === name) {
            const local = zip.readUInt32LE(at + 42);
            const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
            return zlib.inflateRawSync(zip.subarray(data, data + size)).toString();
        }
        at += 46 + len;
    }
    throw new Error(`${name} is not in the archive`);
};

let admin: Awaited<ReturnType<typeof signIn>>;
before(async () => {
    await start();
    admin = await signIn('admin');
});
after(stop);

test('the whole workflow, then the dashboard and all four reports', async () => {
    const T = admin.token;
    const [manager, packer] = [await signIn('order_manager'), await signIn('packing_staff')];
    const [a, b] = [await newProduct(T, { name: 'NFC Card' }), await newProduct(T, { name: 'Review Stand', initial_stock: 3 })];
    const [dtdc] = await ok('GET', '/couriers', T);
    assert.equal(dtdc.name, 'DTDC', 'there from the start');
    const courier = await ok('PATCH', `/couriers/${dtdc._id}`, T, { tracking_url_template: 'https://track.example.com/{tracking_id}' });
    const customer = await newCustomer(manager.token, { name: '=HYPERLINK("x")' });
    const o = await newOrder(manager.token, [line(a.variant, 1, 799), line(b.variant, 2, 100, { customisation: { required: true, type: 'Logo' } })], {
        customer: customer._id, is_custom: true, final_product_amount: 699, shipping_charged: 80, payments: [{ amount: 300, method: 'upi' }],
    });
    assert.equal((await ok('GET', '/orders?queue=to_customise', T)).total, 1);
    await mustMove(manager.token, o._id, 'customising');
    await mustMove(manager.token, o._id, 'packing');
    assert.equal((await ok('GET', '/orders?queue=to_pack', packer.token)).total, 1);
    await mustMove(packer.token, o._id, 'packed');
    assert.deepEqual([await stockOf(T, a._id), await stockOf(T, b._id)], [9, 1]);
    assert.equal((await call('PUT', `/shipping/${o._id}/expense`, manager.token, { actual_expense: 60 })).status, 409, 'not shipped yet');
    const shipped = await mustMove(manager.token, o._id, 'shipped', { shipping: { courier: courier._id, tracking_id: 'AB 1', actual_expense: 50 } });
    assert.equal(shipped.shipping.tracking_url, 'https://track.example.com/AB%201');
    assert.deepEqual([shipped.shipping.actual_expense, shipped.shipping.margin], [50, 30]);
    assert.equal((await ok('GET', '/shipping?missing_expense=true', T)).total, 0);
    assert.equal((await ok('PUT', `/shipping/${o._id}/expense`, manager.token, { actual_expense: 60 })).shipping.margin, 20);
    assert.equal((await ok('PUT', `/shipping/${o._id}/expense`, manager.token, { actual_expense: 90 })).shipping.margin, -10);
    const delivered = await mustMove(manager.token, o._id, 'delivered');
    assert.ok(delivered.shipping.delivered_at);
    assert.equal(delivered.total_amount, 779, 'courier cost never changes the order value');

    // Another currency, and orders that must not count.
    const aed = await newOrder(T, [line(a.variant, 1, 50)], { currency: 'AED', shipping_charged: 10 });
    const gone = await newOrder(T, [line(a.variant, 1, 5000)]);
    await mustMove(T, gone._id, 'cancelled');

    const d = await ok('GET', '/dashboard', T);
    assert.deepEqual([d.orders.total, d.orders.delivered, d.orders.to_pack, d.orders.cancelled], [3, 1, 1, 1]);
    assert.deepEqual(d.sales, [
        { currency: 'AED', total_sales: 50, order_value: 60, collected: 0, outstanding: 60, received_in_period: 0 },
        { currency: 'INR', total_sales: 699, order_value: 779, collected: 300, outstanding: 479, received_in_period: 300 },
    ]);
    assert.equal(d.stock_alerts.total, 1);
    assert.equal(d.stock_alerts.items[0].product_name, 'Review Stand');
    const limited = await ok('GET', '/dashboard', manager.token);
    assert.equal(limited.sales, null);
    assert.ok(!('net_sales' in limited.top_products[0]));

    const sales = await ok('GET', '/reports/sales', T);
    assert.deepEqual(sales.totals, [
        { currency: 'AED', orders: 1, product_sales: 50, discounts: 0, total_sales: 50 },
        { currency: 'INR', orders: 1, product_sales: 999, discounts: 300, total_sales: 699 },
    ]);
    assert.equal(sales.items.length, 2, 'one row per day and currency');
    assert.equal((await ok('GET', '/reports/sales?currency=INR', T)).totals.length, 1);
    assert.equal((await ok('GET', '/reports/sales?from=2020-01-01&to=2020-01-31', T)).total, 0);

    const products = await ok('GET', '/reports/products?currency=INR&sort=product', T);
    assert.deepEqual(products.items.map((r: any) => [r.product, r.quantity, r.gross_sales, r.orders]), [['NFC Card', 1, 799, 1], ['Review Stand', 2, 200, 1]]);
    assert.equal(products.totals[0].net_sales, 699, 'lines add up to total sales');
    assert.equal((await ok('GET', '/reports/products?search=review', T)).total, 1);

    const shipping = await ok('GET', '/reports/shipping', T);
    assert.deepEqual([shipping.items[0].collected, shipping.items[0].expense, shipping.items[0].margin, shipping.items[0].courier], [80, 90, -10, 'DTDC']);
    const orders = await ok('GET', '/reports/orders?sort=-total_amount&limit=2', T);
    assert.deepEqual([orders.total, orders.pages, orders.items.length, orders.items[0].total_amount], [3, 2, 2, 5000]);
    assert.equal(orders.totals.find((t: any) => t.currency === 'INR').total_amount, 779, 'cancelled orders are listed but not summed');

    // Conversion only on request, only with a documented rate.
    assert.equal((await ok('GET', '/reports/sales', T)).consolidated, null);
    assert.deepEqual((await ok('GET', '/reports/sales?consolidate_to=INR', T)).consolidated.missing_rates, ['AED']);
    await ok('PATCH', '/settings', T, { conversion_rates: [{ from: 'AED', to: 'INR', rate: 23, as_of: '2026-12-01', source: 'Bank rate' }] });
    const c = (await ok('GET', '/reports/sales?consolidate_to=INR', T)).consolidated;
    assert.deepEqual([c.totals.total_sales, c.rates[0].source], [699 + 1150, 'Bank rate']);
    assert.equal(aed.currency, 'AED');

    const raw = (name: string) => fetch(`${origin()}/api/v1/oms/reports/${name}`, { headers: { Authorization: `Bearer ${T}` } });
    const csv = await (await raw('orders/export?format=csv')).text();
    assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), 'formulas are neutralised');
    const xlsx = Buffer.from(await (await raw('orders/export?format=xlsx')).arrayBuffer());
    const sheet = unzip(xlsx, 'xl/worksheets/sheet1.xml');
    assert.ok(sheet.includes('=HYPERLINK(&quot;x&quot;)</t>') && sheet.includes('<v>5000</v>'), 'text stays text, numbers stay numbers');
    if (process.env.OMS_TEST_KEEP_XLSX) fs.writeFileSync(process.env.OMS_TEST_KEEP_XLSX, xlsx);
    assert.equal((await call('GET', '/reports/orders/export', manager.token)).status, 403);

    const actions = (await ok('GET', `/activity-logs?entity_id=${o._id}&limit=100`, T)).items.map((l: any) => l.action);
    for (const x of ['order.created', 'payment.recorded', 'order.status_changed', 'shipping.expense_updated']) assert.ok(actions.includes(x), x);
    const seen = await ok('GET', `/customers/${customer._id}`, T);
    assert.deepEqual(seen.totals, [{ currency: 'INR', orders: 1, purchases: 779, paid: 300, outstanding: 479 }]);
});

test('days follow the business time zone', () => {
    const r = dateRange('2026-12-01', '2026-12-31', 'Asia/Kolkata')!;
    assert.equal(r.$gte!.toISOString(), '2026-11-30T18:30:00.000Z');
    assert.equal(r.$lt!.toISOString(), '2026-12-31T18:30:00.000Z');
    assert.match(today('Asia/Kolkata'), /^\d{4}-\d\d-\d\d$/);
});

test('consolidation never guesses, CSV escapes', () => {
    const r = consolidate([{ currency: 'USD', x: 1 }, { currency: 'INR', x: 2 }], 'INR', ['x'], []);
    assert.deepEqual([r.totals, r.missing_rates], [null, ['USD']]);
    const rate = { from: 'USD', to: 'INR', rate: 80, as_of: new Date(), source: 'Test' };
    assert.deepEqual(consolidate([{ currency: 'USD', x: 1, orders: 3 }, { currency: 'INR', x: 2, orders: 4 }], 'INR', ['x'], [rate]).totals, { x: 82, orders: 7 }, 'money is converted, counts are only added');
    assert.equal(toCsv(['a'], [['x,"y"'], [-5]]), '\uFEFFa\r\n"x,""y"""\r\n-5\r\n');
});
