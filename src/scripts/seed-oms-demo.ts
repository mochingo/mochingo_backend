import 'dotenv/config';
import mongoose, { type Model } from 'mongoose';
import connectDB from '../config/db.js';
import { ensureOmsReady } from '../modules/oms/bootstrap.js';
import { ALL_PERMISSIONS } from '../modules/oms/constants/permissions.js';
import type { OrderStatus, PaymentMethod } from '../modules/oms/constants/order.constants.js';
import OmsCourier from '../modules/oms/models/OmsCourier.js';
import OmsCustomer from '../modules/oms/models/OmsCustomer.js';
import OmsInventoryMovement from '../modules/oms/models/OmsInventoryMovement.js';
import { OmsCounter, OmsFile } from '../modules/oms/models/OmsMeta.js';
import OmsOrder from '../modules/oms/models/OmsOrder.js';
import OmsPayment from '../modules/oms/models/OmsPayment.js';
import OmsProduct, { OmsVariant } from '../modules/oms/models/OmsProduct.js';
import OmsSession from '../modules/oms/models/OmsSession.js';
import OmsUser from '../modules/oms/models/OmsUser.js';
import { customerService } from '../modules/oms/services/customer.service.js';
import { inventoryService } from '../modules/oms/services/inventory.service.js';
import { orderService } from '../modules/oms/services/order.service.js';
import { paymentService } from '../modules/oms/services/payment.service.js';
import { courierService } from '../modules/oms/services/shipping.service.js';
import { userService } from '../modules/oms/services/user.service.js';
import type { Actor } from '../modules/oms/types/index.js';

/**
 * Demo data for trying out the order management. Only for a database on this computer.
 *   npm run seed:oms-demo                adds it (OMS_DEMO_PASSWORD is the password of the two demo employees)
 *   npm run seed:oms-demo -- --remove    removes it, with every order made for a demo customer and the demo stock
 * The orders use the real products (npm run seed:oms-products), which always stay.
 * Everything goes through the normal services, so stock, balances and history add up. What was added is remembered in
 * `oms_demo_seed`; nothing else is ever removed. The activity log is append-only, so its entries stay and show the real time.
 */
type Kind = 'users' | 'couriers' | 'customers' | 'movements';
type Added = { _id: string; complete: boolean } & Record<Kind, mongoose.Types.ObjectId[]>;
const memory = () => mongoose.connection.db!.collection<Added>('oms_demo_seed');
const GOODS = [
    'NFC GOOGLE STAND', 'NFC INSTA STAND', 'NFC ALL IN ONE STAND', 'NFC BUSINESS CARD', 'NFC WA CARD', 'GOOGLE QR ONLY STAND', 'INSTA GOOGLE COMBINED STAND', 'NFC GOOGLE CARD',
    'WA QR ONLY STAND', 'NFC INSTA CARD', 'NFC ALL IN ONE CARD', 'INSTA WA COMBINED STAND', 'GOOGLE QR ONLY CARD', 'NFC WA STAND', 'NFC INSTA QR ONLY STAND', 'CUSTOM STANDS',
    'INSTA GOOGLE COMBINED CARD', 'NFC BUSINESS CARD CUSTOM', 'WA QR ONLY CARD', 'NFC INSTA QR ONLY CARD', 'INSTA WA COMBINED CARD',
];
const DAY = 86_400_000;
const START = 75;
const ago = (days: number) => new Date(Date.now() - days * DAY);
const day = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(ago(days));

/** Everything was just clicked through in seconds. This moves the steps to the days they belong to. */
const HOUR = 3_600_000;
const AFTER: Partial<Record<OrderStatus, number>> = { order_created: 0, customising: 3, packing: 20, packed: 26, cancelled: 45 };
const retime = async (id: string) => {
    const o = (await OmsOrder.findById(id).lean())!;
    const start = o.order_date.getTime() + 10 * HOUR;
    const { shipped_at, delivered_at } = o.shipping;
    let last = 0;
    const history = o.status_history.map((h, n, all) => {
        const wanted = h.to === 'shipped' && shipped_at ? shipped_at.getTime() + 15 * HOUR
            : h.to === 'delivered' && delivered_at ? delivered_at.getTime() + 16 * HOUR
            : h.to === 'returned' && delivered_at ? delivered_at.getTime() + 64 * HOUR : start + (AFTER[h.to] ?? 0) * HOUR;
        last = Math.max(last + 1000, Math.min(wanted, Date.now() - (all.length - n) * 60_000));
        return { ...h, at: new Date(last) };
    });
    const created_at = history[0].at;
    const packed = history.find((h) => h.to === 'packed')?.at ?? created_at;
    await OmsOrder.collection.updateOne({ _id: o._id }, { $set: { status_history: history as any, created_at, updated_at: new Date(last) } });
    await OmsPayment.collection.updateMany({ order: o._id }, { $set: { created_at } });
    await OmsInventoryMovement.collection.updateMany({ order: o._id, type: 'order_packed' }, { $set: { created_at: packed } });
    await OmsInventoryMovement.collection.updateMany({ order: o._id, type: { $ne: 'order_packed' } }, { $set: { created_at: new Date(last) } });
};

const add = async () => {
    const password = process.env.OMS_DEMO_PASSWORD || '';
    if (password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) throw new Error('Set OMS_DEMO_PASSWORD to at least 10 characters with letters and numbers');
    if (await memory().findOne({ _id: 'main' })) throw new Error('The demo data is already there. Remove it first with: npm run seed:oms-demo -- --remove');
    const boss = await OmsUser.findOne({ role: 'admin', is_active: true }).sort({ created_at: 1 }).lean();
    if (!boss) throw new Error('Create an admin first with: npm run seed:oms-admin');
    const as = (u: { _id: unknown; name: string; email: string }): Actor =>
        ({ id: String(u._id), name: u.name, email: u.email, role: 'admin', permissions: new Set(ALL_PERMISSIONS), session_id: '', must_change_password: false, ip: 'demo' });
    const admin = as(boss);

    const variant = async (name: string) => {
        const product = await OmsProduct.findOne({ name, is_active: true }).lean();
        const main = product && (await OmsVariant.findOne({ product: product._id, is_default: true }).lean());
        if (!main) throw new Error(`The product ${name} is missing. Run this first: npm run seed:oms-products`);
        return { id: String(main._id), price: product.default_price || 1800, track: product.track_stock, made: name.includes('CUSTOM') };
    };
    const goods: Awaited<ReturnType<typeof variant>>[] = [];
    for (const name of GOODS) goods.push(await variant(name));
    const named = (name: string) => goods[GOODS.indexOf(name)];

    await memory().insertOne({ _id: 'main', complete: false, users: [], couriers: [], customers: [], movements: [] });
    const keep = async <T extends { _id: unknown }>(kind: Kind, made: T): Promise<T> => {
        await memory().updateOne({ _id: 'main' }, { $push: { [kind]: new mongoose.Types.ObjectId(String(made._id)) } } as any);
        return made;
    };
    const person = async (name: string, email: string, role: 'order_manager' | 'packing_staff') => {
        await userService.create(admin, { name, email, phone: '', role, password });
        const user = (await OmsUser.findOneAndUpdate({ email }, { must_change_password: false }, { new: true }).lean())!;
        return as(await keep('users', user));
    };
    const manager = await person('Meera (demo)', 'manager@demo.test', 'order_manager');
    const packer = await person('Dev (demo)', 'packing@demo.test', 'packing_staff');

    const stock = async (by: Actor, id: string, input: Parameters<typeof inventoryService.change>[2]) => {
        await inventoryService.change(by, id, input);
        return keep('movements', (await OmsInventoryMovement.findOne({ variant: id }).sort({ _id: -1 }).lean())!);
    };
    for (const g of goods) if (g.track) await stock(admin, g.id, { type: 'addition', quantity: 60, reason: 'Demo stock' });
    const opening = (await memory().findOne({ _id: 'main' }))!.movements;

    const people: [string, string, string, string, string, string, 'individual' | 'business'][] = [
        ['Rahul Varma', '+919000000001', '14 Marine Drive', 'Kochi', 'Kerala', '682001', 'individual'],
        ['Copper Kettle Cafe', '+919000000002', '8 Residency Road', 'Bengaluru', 'Karnataka', '560025', 'business'],
        ['Sara Thomas', '+919000000003', '21 Hill Road, Bandra', 'Mumbai', 'Maharashtra', '400050', 'individual'],
        ['Palm Court Trading', '+971500000004', 'Office 12, Example Tower', 'Dubai', 'Dubai', '', 'business'],
        ['Nikhil Rao', '+919000000005', '5 FC Road', 'Pune', 'Maharashtra', '411004', 'individual'],
        ['Happy Tails Pet Shop', '+919000000006', '33 Anna Salai', 'Chennai', 'Tamil Nadu', '600002', 'business'],
        ['Fathima Noor', '+919000000007', '9 Beach Road', 'Kozhikode', 'Kerala', '673032', 'individual'],
        ['Lakeside Dental Clinic', '+919000000008', '2 Lake View Street', 'Hyderabad', 'Telangana', '500034', 'business'],
        ['Emily Carter', '+12025550109', '100 Example Street', 'Washington', 'DC', '20001', 'individual'],
    ];
    const customers: any[] = [];
    for (const [i, [name, whatsapp, address, city, state, postal_code, type]] of people.entries()) {
        const country = whatsapp.startsWith('+91') ? 'IN' : whatsapp.startsWith('+971') ? 'AE' : 'US';
        customers.push(await keep('customers', await customerService.create(manager, {
            name, whatsapp, email: `customer${i + 1}@example.com`, address, city, state, postal_code, country, type, notes: i % 3 === 1 ? 'Demo customer. Prefers a WhatsApp message before delivery.' : 'Demo customer',
        }) as any));
    }
    const courier = async (name: string) => String((await keep('couriers', await courierService.create(admin, { name, tracking_url_template: 'https://example.com/track/{tracking_id}', contact: '' })))._id);
    const couriers = [await courier('Swift Courier (demo)'), await courier('City Express (demo)')];

    // [days ago, where it ends up]. Oldest first, so the order numbers follow the dates.
    const plan: [number, OrderStatus | 'inspected'][] = [
        [70, 'delivered'], [66, 'delivered'], [63, 'delivered'], [60, 'inspected'], [57, 'delivered'], [54, 'delivered'], [51, 'cancelled'], [48, 'delivered'], [45, 'delivered'],
        [42, 'delivered'], [39, 'delivered'], [36, 'delivered'], [33, 'delivered'], [30, 'delivered'], [27, 'delivered'], [25, 'delivered'], [23, 'cancelled'], [21, 'delivered'],
        [19, 'delivered'], [17, 'delivered'], [15, 'returned'], [13, 'delivered'], [11, 'delivered'], [9, 'delivered'], [8, 'shipped'], [7, 'shipped'], [6, 'shipped'],
        [5, 'packed'], [4, 'packed'], [4, 'packing'], [3, 'customising'], [2, 'packing'], [2, 'customising'], [1, 'order_created'], [1, 'order_created'], [0, 'order_created'],
    ];
    const RATE: Record<string, number> = { INR: 1, AED: 0.05, USD: 0.0125 };
    const orders: { id: string; paid: { _id: unknown; amount: number }[] }[] = [];
    for (const [i, [age, goal]] of plan.entries()) {
        const customer = customers[(i * 4 + (i % 9 === 0 ? 1 : 0)) % customers.length];
        const currency = customer.country === 'AE' ? 'AED' : customer.country === 'US' ? 'USD' : 'INR';
        const money = (rupees: number) => Math.round(rupees * RATE[currency]);
        const first = goal === 'customising' ? named('NFC BUSINESS CARD CUSTOM') : goods[i % goods.length];
        const second = goods[(i * 7 + 3) % goods.length];
        const custom = first.made || i % 5 === 2;
        const lines = [{ ...first, quantity: 1 + (i % 3) }, ...(second !== first && i % 2 ? [{ ...second, quantity: 1 }] : [])];
        const subtotal = lines.reduce((sum, l) => sum + money(l.price) * l.quantity, 0);
        const final = i % 4 === 1 ? subtotal - money(50) : null;
        const shipping = i % 6 === 5 ? 0 : money(currency === 'INR' ? 80 : 800);
        const total = (final ?? subtotal) + shipping;
        const part = i % 4 === 3 ? 0 : i % 4 === 2 ? Math.round(total / 2) : total;
        const order: any = await orderService.create(i % 3 ? manager : admin, {
            allow_same: true, customer: String(customer._id), currency, is_custom: custom, order_date: day(age), final_product_amount: final, shipping_charged: shipping,
            items: lines.map((l, n) => ({
                variant: l.id, quantity: l.quantity, unit_price: money(l.price), files: [],
                customisation: custom && !n
                    ? { required: true, type: 'Logo print', customer_text: customer.name, instagram_url: 'https://example.com/profile', design_instructions: 'Logo in the centre, name below it in small letters.' }
                    : { required: false },
            })),
            internal_notes: i % 5 === 0 ? 'Regular customer. Call before delivery.' : '', assigned_to: i % 7 === 6 ? null : packer.id,
            payments: part ? [{ amount: part, method: (['upi', 'bank_transfer', 'cash'] as PaymentMethod[])[i % 3], paid_at: day(age), reference: `DEMO${1000 + i}` }] : [],
        });
        const id = String(order._id);
        orders.push({ id, paid: order.payments });

        const to = (status: OrderStatus, remarks = '', shippingInput?: object) =>
            orderService.changeStatus(packer, id, { status, remarks, override: false, allow_oversell: false, ...(status === 'cancelled' && i % 2 === 0 && goal === 'cancelled' ? { restock: true } : {}), shipping: shippingInput as any });
        const end = goal === 'inspected' || goal === 'returned' ? 'delivered' : goal === 'cancelled' ? 'packed' : goal;
        const sent = Math.max(0, age - 2);
        for (const status of [...(custom ? ['customising'] : []), 'packing', 'packed', 'shipped', 'delivered'] as OrderStatus[]) {
            if (end === 'order_created') break;
            await to(status, '', status === 'shipped' ? { courier: couriers[i % 2], tracking_id: `DEMO${88000 + i}`, shipped_at: day(sent), expected_delivery_at: day(sent - 4), actual_expense: money(currency === 'INR' ? 55 + (i % 7) * 6 : 620) } : status === 'delivered' ? { delivered_at: day(Math.max(0, age - 5)) } : undefined);
            if (status === end) break;
        }
        if (goal === 'cancelled') await to('cancelled', 'Customer changed their mind');
        if (goal === 'returned' || goal === 'inspected') await to('returned', 'Wrong design received');
        if (goal === 'inspected') await orderService.inspect(packer, id, { lines: lines.filter((l) => l.track).map((l, n) => ({ variant: l.id, restock: n ? l.quantity : l.quantity - 1 })), notes: 'One piece scratched' });

        await retime(id);
    }

    // Older set-up work belongs before the first order.
    const setUp = { $set: { created_at: ago(START), updated_at: ago(START) } };
    const known = (await memory().findOne({ _id: 'main' }))!;
    for (const [model, ids] of [[OmsUser, known.users], [OmsCustomer, known.customers], [OmsCourier, known.couriers]] as [Model<any>, any[]][]) {
        await model.collection.updateMany({ _id: { $in: ids } }, setUp);
    }
    await OmsInventoryMovement.collection.updateMany({ _id: { $in: opening } }, setUp);

    // Things that went wrong and were put right, and shelves that need filling.
    const wrong = orders[24].paid[0] ?? orders[25].paid[0];
    await paymentService.reverse(admin, String(wrong._id), 'Transfer was sent back by the bank');
    await paymentService.correct(admin, String(orders[21].paid[0]._id), { method: 'cash', reason: 'It was paid in cash' });
    await stock(packer, named('NFC GOOGLE STAND').id, { type: 'addition', quantity: 25, reason: 'New delivery from the printer' });
    await stock(packer, named('NFC WA CARD').id, { type: 'adjustment', counted_stock: 3, reason: 'Counted the shelf' });
    await stock(packer, named('NFC INSTA STAND').id, { type: 'adjustment', counted_stock: 0, reason: 'Counted the shelf' });
    await memory().updateOne({ _id: 'main' }, { $set: { complete: true } });
    console.log(`Demo data added: ${orders.length} orders, ${customers.length} customers, 2 employees, with stock for ${opening.length} products.`);
};

const remove = async () => {
    const known = await memory().findOne({ _id: 'main' });
    if (!known) return console.log('There is no demo data to remove.');
    const has = (ids: unknown[], id: unknown) => ids.some((x) => String(x) === String(id));
    const orders = await OmsOrder.find({ customer: { $in: known.customers } }).distinct('_id');
    // Uploaded files lose their owner here; the normal clean-up of unused files then deletes them.
    await OmsFile.updateMany({ order: { $in: orders } }, { $set: { order: null, order_item: null } });
    await OmsPayment.deleteMany({ order: { $in: orders } });
    await OmsOrder.deleteMany({ _id: { $in: orders } });
    // Stock goes back to what the remaining entries say, as if the demo had never been there.
    const demo = { $or: [{ order: { $in: orders } }, { _id: { $in: known.movements } }] };
    const variants = await OmsInventoryMovement.distinct('variant', demo);
    await OmsInventoryMovement.deleteMany(demo);
    for (const variant of variants) {
        let next = 0;
        for (const m of await OmsInventoryMovement.find({ variant, state: 'applied' }).sort({ _id: 1 }).lean()) {
            const previous = next;
            next += m.quantity;
            await OmsInventoryMovement.collection.updateOne({ _id: m._id }, { $set: { previous_stock: previous, new_stock: next } });
        }
        await OmsVariant.updateOne({ _id: variant }, { $set: { stock: next } });
    }
    await OmsCustomer.deleteMany({ _id: { $in: known.customers } });
    // Still used by own records: these stay.
    const usedCouriers = await OmsOrder.distinct('shipping.courier');
    const couriers = known.couriers.filter((c) => !has(usedCouriers, c));
    await OmsCourier.deleteMany({ _id: { $in: couriers } });
    await OmsSession.deleteMany({ user: { $in: known.users } });
    const busy = await OmsOrder.exists({ $or: [{ created_by: { $in: known.users } }, { assigned_to: { $in: known.users } }] });
    if (busy) await OmsUser.updateMany({ _id: { $in: known.users } }, { is_active: false });
    else await OmsUser.deleteMany({ _id: { $in: known.users } });
    if (!(await OmsOrder.countDocuments())) await OmsCounter.deleteOne({ _id: 'order' });
    await memory().deleteOne({ _id: 'main' });
    console.log(`Demo data removed, with ${orders.length} orders.${busy ? ' The demo employees have own orders, so they were deactivated instead.' : ''} The activity log keeps its entries.`);
};

const run = async () => {
    const host = /^mongodb:\/\/(?:[^@/]*@)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/;
    if (process.env.NODE_ENV === 'production' || !host.test(process.env.MONGODB_URI || '')) throw new Error('Demo data only goes into a database on this computer');
    await connectDB();
    await ensureOmsReady();
    await (process.argv.includes('--remove') ? remove() : add());
    await mongoose.disconnect();
};

run().catch((err) => {
    console.error('Stopped:', err.message);
    process.exit(1);
});
