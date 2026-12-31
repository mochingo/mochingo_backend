import mongoose, { Types, type ClientSession } from 'mongoose';
import { STATUS_LABELS, STOCK_OUT_STATUSES, type OrderStatus } from '../constants/order.constants.js';
import { publish } from '../integrations/events.js';
import type { IAddress } from '../models/OmsCustomer.js';
import type { ICustomisation, IItemLink, IOmsOrder, IOrderItem, OrderDoc } from '../models/OmsOrder.js';
import { productRepository, variantRepository } from '../repositories/catalog.repository.js';
import { customerRepository } from '../repositories/customer.repository.js';
import { draftRepository } from '../repositories/draft.repository.js';
import { fileRepository } from '../repositories/meta.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import { paymentRepository } from '../repositories/payment.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { can, type Actor } from '../types/index.js';
import { runAtomic } from '../utils/atomic.js';
import { dateRange } from '../utils/dates.js';
import { diff } from '../utils/diff.js';
import { addMoney, computeTotals, paymentState, roundMoney, shippingMargin } from '../utils/money.js';
import { conflict, forbidden, notFound, OmsError, onField } from '../utils/oms-error.js';
import { containsRegex, parseSort, toPage, type PageQuery } from '../utils/query.js';
import { activityService } from './activity.service.js';
import { checkAddress } from './customer.service.js';
import { draftService } from './draft.service.js';
import { fileService, fileView } from './file.service.js';
import { orderStock } from './inventory.service.js';
import { withOrder } from './order-lock.js';
import { allowedStatuses, assertMayMove, delayedDays, delayedFilter, detailsEditable, itemsEditable, pastDay, QUEUES, salesEditable, visibleTo } from './order-rules.js';
import { assertWithinBalance, insertPayment, preparePayment, refreshPayments, type PaymentInput } from './payment.service.js';
import { incentiveAmount, orderSourceService, salesNames, salesPersonService } from './sales.service.js';
import { sameOrders } from './same-order.service.js';
import { settingsService } from './settings.service.js';
import { applyShipping, type ShippingInput } from './shipping-fields.js';

export interface ItemInput {
    _id?: string;
    variant: string;
    quantity: number;
    unit_price: number;
    customisation: Partial<ICustomisation>;
    links?: IItemLink[];
    files: string[];
}
export interface OrderQuery extends PageQuery {
    search?: string; from?: string; to?: string; status?: string[]; queue?: string; payment_status?: string[];
    is_custom?: boolean; pickup?: boolean; currency?: string; customer?: string; assigned_to?: string; sales_person?: string; source?: string; sort?: string;
}

const AMOUNT_FIELDS = ['product_subtotal', 'discount', 'final_product_amount', 'shipping_charged', 'total_amount', 'amount_paid', 'balance', 'payment_status'];
const entity = (o: { _id: unknown; order_number: string }) => ({ type: 'order', id: o._id, label: o.order_number });

/** Removes everything the employee may not see. Applied to every order that leaves the API. */
const redact = (order: IOmsOrder, actor: Actor) => {
    const { stock_task: _t, stock_cycle: _c, request_id: _r, lock: _l, ...out } = order as Record<string, any>;
    if (!can(actor, 'orders.view_amounts')) {
        for (const f of AMOUNT_FIELDS) delete out[f];
        out.items = out.items?.map(({ unit_price: _u, line_total: _lt, ...i }: any) => i);
        if (out.customer_snapshot) out.customer_snapshot = { ...out.customer_snapshot, email: '' };
        delete out.internal_notes;
    }
    if (!can(actor, 'reports.incentives')) {
        delete out.incentive_percent;
        delete out.incentive_amount;
    }
    if (!can(actor, 'shipping.view')) delete out.shipping;
    else if (!can(actor, 'shipping.expense') && out.shipping) {
        const { actual_expense: _e, margin: _m, ...shipping } = out.shipping;
        out.shipping = shipping;
    }
    return out;
};

export const buildOrderFilter = async (actor: Actor, q: Partial<OrderQuery>): Promise<Record<string, unknown>> => {
    const { timezone, delayed_after_days } = await settingsService.get();
    const and: Record<string, unknown>[] = [visibleTo(actor)];
    const range = dateRange(q.from, q.to, timezone);
    if (range) and.push({ order_date: range });
    if (q.queue) and.push(q.queue === 'delayed' ? delayedFilter(delayed_after_days) : QUEUES[q.queue]);
    if (q.status?.length) and.push({ status: { $in: q.status } });
    if (q.payment_status?.length && can(actor, 'orders.view_amounts')) and.push({ payment_status: { $in: q.payment_status } });
    if (q.is_custom !== undefined) and.push({ is_custom: q.is_custom });
    if (q.pickup !== undefined) and.push({ pickup: q.pickup ? true : { $ne: true } });
    if (q.currency) and.push({ currency: q.currency });
    if (q.customer) and.push({ customer: new Types.ObjectId(q.customer) });
    if (q.assigned_to) and.push({ assigned_to: q.assigned_to === 'none' ? null : new Types.ObjectId(q.assigned_to === 'me' ? actor.id : q.assigned_to) });
    for (const f of ['sales_person', 'source'] as const) if (q[f]) and.push({ [f]: q[f] === 'none' ? null : new Types.ObjectId(q[f]) });
    if (q.search?.trim()) {
        const rx = containsRegex(q.search);
        const digits = q.search.replace(/\D/g, '').replace(/^0+/, '');
        and.push({
            $or: [
                { order_number: rx }, { 'customer_snapshot.name': rx }, { 'customer_snapshot.business_name': rx }, { 'shipping.tracking_id': rx },
                ...(digits.length >= 4 ? [{ 'customer_snapshot.whatsapp': containsRegex(digits) }] : []),
            ],
        });
    }
    return { $and: and };
};
/** visibleTo() uses a string id; aggregation pipelines do not cast, so they need real ObjectIds. */
export const castActorScope = (filter: Record<string, any>, actor: Actor): Record<string, any> => {
    const me = new Types.ObjectId(actor.id);
    const walk = (v: any): any =>
        Array.isArray(v) ? v.map(walk) : v && v.constructor === Object ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'assigned_to' && x === actor.id ? me : walk(x)])) : v;
    return walk(filter);
};

/** Turns the form's lines into order lines with name, SKU and price copied in. */
const buildItems = async (input: ItemInput[], currency: string, existing: IOrderItem[] = [], session?: ClientSession): Promise<IOrderItem[]> => {
    const variants = new Map((await variantRepository.findMany(input.map((i) => i.variant), session)).map((v) => [String(v._id), v]));
    const products = new Map((await productRepository.findMany([...variants.values()].map((v) => v.product), session)).map((p) => [String(p._id), p]));
    return input.map((i) => {
        const old = existing.find((e) => String(e._id) === i._id);
        const unit_price = roundMoney(i.unit_price, currency);
        const common = {
            quantity: i.quantity, unit_price, line_total: roundMoney(unit_price * i.quantity, currency),
            parts: [], customisation: i.customisation as ICustomisation, links: i.links ?? [], files: i.files.map((f) => new Types.ObjectId(f)),
        };
        if (old && String(old.variant) === i.variant) {
            return {
                _id: old._id, product: old.product, variant: old.variant, product_name: old.product_name, variant_name: old.variant_name,
                sku: old.sku, track_stock: old.track_stock, ...common,
                // What is in the parcel stays in it. Taking the missing pieces off the order settles them.
                packed: Math.min(old.packed, i.quantity), out_of_stock: old.out_of_stock && old.packed < i.quantity,
            };
        }
        const variant = variants.get(i.variant);
        const product = variant && products.get(String(variant.product));
        if (!variant || !product) throw new OmsError('One of the selected products no longer exists');
        if (!variant.is_active || !product.is_active) throw new OmsError(`${product.name} is not active and cannot be ordered`);
        return {
            _id: new Types.ObjectId(), product: product._id, variant: variant._id, product_name: product.name, variant_name: variant.name,
            sku: variant.sku, track_stock: product.track_stock && product.product_type === 'physical', ...common, packed: 0, out_of_stock: false,
        };
    });
};
const attachFiles = async (order: OrderDoc, session?: ClientSession) => {
    for (const item of order.items) if (item.files.length) await fileRepository.attach([...item.files], { order: order._id, order_item: item._id }, session);
};
const activeUser = async (id: string) => {
    const user = await userRepository.findById(id);
    if (!user?.is_active) throw onField('assigned_to', 'Choose an active employee');
    return user;
};
const recordStatus = (order: OrderDoc, actor: Actor, to: OrderStatus, remarks: string, override: boolean) => {
    order.status_history.push({ from: order.status, to, by: actor.id as any, by_name: actor.name, at: new Date(), remarks, override });
    order.status = to;
};

export const orderService = {
    async list(actor: Actor, q: OrderQuery) {
        const amounts = can(actor, 'orders.view_amounts');
        const sort = parseSort(q.sort, {
            order_date: 'order_date', order_number: 'created_at', customer: 'customer_snapshot.name', status: 'status', updated_at: 'updated_at',
            ...(amounts ? { total: 'total_amount', balance: 'balance' } : {}),
        }, '-order_date');
        const { items, total } = await orderRepository.list(await buildOrderFilter(actor, q), sort, q);
        const [users, { delayed_after_days }, salesName] = await Promise.all([userRepository.list(), settingsService.get(), salesNames()]);
        const nameOf = (id: unknown) => users.find((u) => String(u._id) === String(id))?.name ?? '';
        return toPage(
            items.map(({ status_history, ...o }) => ({
                ...redact(o as IOmsOrder, actor), delayed_days: delayedDays({ ...o, status_history }, delayed_after_days), assigned_to_name: nameOf(o.assigned_to), created_by_name: nameOf(o.created_by),
                sales_person_name: salesName(o.sales_person), source_name: salesName(o.source),
                item_count: o.items.reduce((n, i) => n + i.quantity, 0), allowed_statuses: allowedStatuses(actor, o),
            })),
            total, q
        );
    },

    canSee: async (actor: Actor, id: string) => can(actor, 'orders.view') && Boolean(await orderRepository.findOne({ $and: [{ _id: id }, visibleTo(actor)] })),
    /** Same answer for "does not exist" and "not yours", so order ids cannot be probed. */
    async assertVisible(actor: Actor, id: string) {
        if (!(await this.canSee(actor, id))) throw notFound('Order');
    },

    async get(actor: Actor, id: string) {
        const order = await orderRepository.findOne({ $and: [{ _id: id }, visibleTo(actor)] });
        if (!order) throw notFound('Order');
        const amounts = can(actor, 'orders.view_amounts');
        const [files, payments, users, activity, { delayed_after_days }, salesName] = await Promise.all([
            fileRepository.forOrder(id),
            can(actor, 'payments.view') ? paymentRepository.forOrder(id) : [],
            userRepository.list(),
            activityService.forOrder(id, amounts, can(actor, 'shipping.expense')),
            settingsService.get(),
            salesNames(),
        ]);
        const nameOf = (uid: unknown) => users.find((u) => String(u._id) === String(uid))?.name ?? '';
        const used = files.filter((f) => order.items.some((i) => i.files.some((x) => String(x) === String(f._id))));
        return {
            ...redact(order, actor),
            delayed_days: delayedDays(order, delayed_after_days),
            files: used.map(fileView),
            payments: payments.map(({ request_id: _r, ...p }) => p),
            activity,
            assigned_to_name: nameOf(order.assigned_to),
            created_by_name: nameOf(order.created_by),
            sales_person_name: salesName(order.sales_person),
            source_name: salesName(order.source),
            allowed_statuses: allowedStatuses(actor, order),
            editable: { items: itemsEditable(order), details: detailsEditable(order), sales: salesEditable(actor, order) },
        };
    },

    async create(actor: Actor, input: {
        request_id?: string; customer: string; pickup?: boolean; delivery_address?: IAddress; order_date?: string; is_custom: boolean; currency: string; items: ItemInput[];
        final_product_amount?: number | null; shipping_charged: number; payments: PaymentInput[]; internal_notes: string; assigned_to?: string | null;
        sales_person?: string | null; source?: string | null; draft?: string; allow_same?: boolean;
    }) {
        // One unfinished order can become one order only, whoever finishes it and however often.
        const request_id = input.draft ? `draft-${input.draft}` : input.request_id;
        const already = async (done: IOmsOrder) => {
            if (input.draft && String(done.created_by) !== actor.id) throw conflict(`This order was already finished as ${done.order_number}`, { code: 'DRAFT_DONE' });
            return this.get(actor, String(done._id));
        };
        if (request_id) {
            const done = await orderRepository.findByRequestId(request_id);
            if (done) return already(done);
        }
        if (input.draft) await draftService.find(actor, input.draft);
        if (input.payments.length && !can(actor, 'payments.create')) throw forbidden('You do not have permission to record payments');
        if (input.assigned_to && input.assigned_to !== actor.id && !can(actor, 'orders.assign')) throw forbidden('You do not have permission to assign orders');
        const settings = await settingsService.get();
        if (!settings.currencies.includes(input.currency)) throw onField('currency', `${input.currency} is not enabled in Settings`);
        const customer = await customerRepository.findById(input.customer);
        if (!customer) throw notFound('Customer');
        if (input.assigned_to) await activeUser(input.assigned_to);
        const seller = input.sales_person ? await salesPersonService.pick(input.sales_person) : null;
        const source = input.source ? await orderSourceService.pick(input.source) : null;
        const { country, state, city, address, postal_code } = input.delivery_address ?? customer.shipping_address ?? customer;
        if (!input.pickup) checkAddress({ country, state, city, address, postal_code }, 'delivery_address.');

        const items = await buildItems(input.items, input.currency);
        const { line_totals: _lt, ...totals } = computeTotals(input.currency, items, input.final_product_amount, input.shipping_charged);
        await fileService.check(actor, items.flatMap((i) => i.files.map(String)), { order: null, draft: input.draft });
        const payments: Awaited<ReturnType<typeof preparePayment>>[] = [];
        for (const p of input.payments) payments.push(await preparePayment(actor, input.currency, p));
        assertWithinBalance(settings.allow_overpayment, input.currency, totals.total_amount, addMoney(input.currency, ...payments.map((p) => p.amount)));

        const order_date = pastDay(input.order_date, settings.timezone, 'The order date', 'order_date');
        if (!input.allow_same) {
            const same = await sameOrders(actor, { customer: input.customer, variants: items.map((i) => String(i.variant)), draft: input.draft });
            if (same.length) throw conflict(same.some((x) => x.kind === 'order') ? 'The same order was added already' : 'This customer has an unfinished order', { code: 'SAME_ORDER', same });
        }
        const order_number = await orderRepository.nextNumber();
        const _id = new mongoose.Types.ObjectId();
        try {
            await runAtomic(async (session) => {
                const order = await orderRepository.create({
                    _id, order_number, request_id, customer: customer._id,
                    customer_snapshot: { name: customer.name, whatsapp: customer.whatsapp, email: customer.email, type: customer.type, business_name: customer.business_name ?? '' },
                    delivery_address: { country, state, city, address, postal_code: postal_code ?? '' }, pickup: Boolean(input.pickup),
                    order_date, items, currency: input.currency, ...totals, amount_paid: 0, ...paymentState(input.currency, totals.total_amount, 0),
                    is_custom: input.is_custom || items.some((i) => i.customisation.required),
                    status_history: [{ from: null, to: 'order_created', by: actor.id as any, by_name: actor.name, at: new Date(), remarks: '', override: false }],
                    assigned_to: (input.assigned_to === undefined ? actor.id : input.assigned_to) as any, created_by: actor.id as any, internal_notes: input.internal_notes,
                    sales_person: seller?._id ?? null, incentive_percent: seller?.incentive_percent ?? 0, incentive_amount: incentiveAmount(input.currency, totals.final_product_amount, seller?.incentive_percent ?? 0),
                    source: source?._id ?? null,
                }, session);
                await activityService.log(actor, 'order.created', entity(order), { total_amount: order.total_amount, currency: order.currency, items: items.length }, session);
                await attachFiles(order, session);
                for (const p of payments) {
                    const saved = await insertPayment(order, actor, p, {}, session);
                    await activityService.log(actor, 'payment.recorded', entity(order), { payment_id: String(saved._id), amount: saved.amount, currency: saved.currency, method: saved.method, reference: saved.reference }, session);
                }
                if (payments.length) {
                    await refreshPayments(order, session);
                    await order.save();
                }
                if (input.draft) {
                    await draftRepository.remove(input.draft, session);
                    await fileRepository.keepFor(input.draft, [], session);
                }
            });
        } catch (err: any) {
            // The same form was submitted twice at the same moment: hand back the order that won.
            const winner = err?.code === 11000 && request_id ? await orderRepository.findByRequestId(request_id) : null;
            if (!winner) throw err;
            return already(winner);
        }
        publish('order.created', { order_id: String(_id), order_number });
        return this.get(actor, String(_id));
    },

    async update(actor: Actor, id: string, input: {
        pickup?: boolean; delivery_address?: IAddress; order_date?: string; is_custom?: boolean; items?: ItemInput[]; final_product_amount?: number | null;
        shipping_charged?: number; internal_notes?: string; sales_person?: string | null; source?: string | null;
    }) {
        await this.assertVisible(actor, id);
        const pricing = input.items !== undefined || input.final_product_amount !== undefined || input.shipping_charged !== undefined;
        if (pricing && !can(actor, 'orders.view_amounts')) throw forbidden('You do not have permission to change items or prices');
        if (input.items && input.final_product_amount === undefined) throw new OmsError('Confirm the final product amount when items change', 422);
        const [{ timezone }, salesName] = await Promise.all([settingsService.get(), salesNames()]);
        await withOrder(id, async (order, session) => {
            const { internal_notes, sales_person, source, ...rest } = input;
            const audited = () => ({ ...snapshot(order), sales_person: salesName(order.sales_person), source: salesName(order.source) });
            if (Object.keys(rest).length && !detailsEditable(order)) throw conflict(`A ${STATUS_LABELS[order.status].toLowerCase()} order can no longer be edited`);
            if ((sales_person !== undefined || source !== undefined) && !salesEditable(actor, order)) throw conflict('Only an admin can change this after the order has left');
            const before = audited();
            if (internal_notes !== undefined) order.internal_notes = internal_notes;
            // Choosing the same person again keeps the percentage the order was made with.
            if (sales_person !== undefined && sales_person !== (order.sales_person ? String(order.sales_person) : null)) {
                const seller = sales_person ? await salesPersonService.pick(sales_person) : null;
                order.sales_person = seller?._id ?? null;
                order.incentive_percent = seller?.incentive_percent ?? 0;
            }
            if (source !== undefined && source !== (order.source ? String(order.source) : null)) order.source = source ? (await orderSourceService.pick(source))._id : null;
            if (input.pickup !== undefined) order.pickup = input.pickup;
            if (input.delivery_address) order.delivery_address = { ...input.delivery_address, postal_code: input.delivery_address.postal_code ?? '' };
            if (!order.pickup && (input.delivery_address || input.pickup === false)) checkAddress(order.delivery_address, 'delivery_address.');
            if (order.pickup) order.label.queued_at = null; // nothing is sent, so nothing is printed
            if (input.order_date) order.order_date = pastDay(input.order_date, timezone, 'The order date', 'order_date');
            if (input.items) {
                if (!itemsEditable(order)) throw conflict('Products can only be changed before the order is packed');
                const items = await buildItems(input.items, order.currency, order.items, session);
                await fileService.check(actor, items.flatMap((i) => i.files.map(String)), { order: order._id }, session);
                order.items = items as any;
            }
            // The label on the parcel would now show the old address.
            if (JSON.stringify(before.delivery_address) !== JSON.stringify(snapshot(order).delivery_address)) order.label.printed_at = null;
            const needsCustom = order.items.some((i) => i.customisation.required);
            if (input.is_custom !== undefined && input.is_custom !== order.is_custom) {
                if (order.status !== 'order_created') throw conflict('The custom-order mark can only change before work on the order starts');
                if (!input.is_custom && needsCustom) throw conflict('Turn off customisation on every product first');
                order.is_custom = input.is_custom;
            }
            if (needsCustom && !order.is_custom) order.is_custom = true;
            if (pricing) {
                const { line_totals: _l, ...totals } = computeTotals(
                    order.currency, order.items,
                    input.final_product_amount === undefined ? order.final_product_amount : input.final_product_amount,
                    input.shipping_charged ?? order.shipping_charged
                );
                Object.assign(order, totals);
                order.shipping.margin = shippingMargin(order.currency, order.shipping_charged, order.shipping.actual_expense);
                await refreshPayments(order, session);
            }
            order.incentive_amount = incentiveAmount(order.currency, order.final_product_amount, order.incentive_percent ?? 0);
            await order.save();
            if (input.items) await attachFiles(order, session);
            const changes = diff(before, audited(), Object.keys(before));
            if (Object.keys(changes).length) await activityService.log(actor, 'order.updated', entity(order), changes, session);
        });
        return this.get(actor, id);
    },

    async changeStatus(actor: Actor, id: string, input: {
        status: OrderStatus; remarks: string; override: boolean; allow_oversell: boolean; restock?: boolean; missing_packed?: boolean; shipping?: ShippingInput & { actual_expense?: number };
    }) {
        await this.assertVisible(actor, id);
        const { timezone } = await settingsService.get();
        const to = input.status;
        const done = await withOrder(id, async (order, session) => {
            const from = order.status;
            // Asking for the status it already has is a repeat (double click, retry), not a second change.
            if (from === to) return null;
            const override = assertMayMove(actor, order, to, input.override);
            // Shipping is the exception: the courier and tracking ID already say what happened.
            if (override && to !== 'shipped' && input.remarks.length < 3) throw onField('remarks', 'Give a reason when overriding the normal sequence', 422);
            if (input.allow_oversell && !can(actor, 'inventory.oversell')) throw forbidden('Only an admin can pack without enough stock');

            const missing = order.items.filter((i) => i.out_of_stock);
            if (STOCK_OUT_STATUSES.includes(to) && missing.length && !input.missing_packed) {
                throw onField('missing_packed', `Still out of stock: ${missing.map((i) => i.product_name).join(', ')}`, 409, { code: 'ITEMS_MISSING' });
            }

            const costs = () => ({ actual_expense: order.shipping.actual_expense, margin: order.shipping.margin });
            const costsBefore = costs();
            if (input.shipping && ['shipped', 'delivered'].includes(to)) await applyShipping(order, input.shipping, timezone);
            if (to === 'shipped') {
                if (!order.shipping.courier) throw onField('courier', 'Choose the courier company before marking the order as shipped', 422);
                if (!order.shipping.tracking_id) throw onField('tracking_id', 'Enter the tracking ID before marking the order as shipped', 422);
                // Whoever ships enters what the courier charged. Seeing it afterwards still needs `shipping.expense`.
                if (input.shipping?.actual_expense !== undefined) order.shipping.actual_expense = roundMoney(input.shipping.actual_expense, order.currency);
                if (order.shipping.actual_expense === null) throw onField('actual_expense', 'Enter the shipping amount before marking the order as shipped', 422);
                order.shipping.margin = shippingMargin(order.currency, order.shipping_charged, order.shipping.actual_expense);
                order.shipping.shipped_at ??= new Date();
            }
            if (to === 'delivered') {
                // Picked up at the office: it was never on its way, and no courier cost is missing.
                if (!order.pickup) order.shipping.shipped_at ??= new Date();
                order.shipping.delivered_at ??= new Date();
            }
            if (!['shipped', 'delivered', 'returned'].includes(to)) order.shipping.shipped_at = null;
            if (!['delivered', 'returned'].includes(to)) order.shipping.delivered_at = null;

            const tracked = orderStock.trackedLines(order).length > 0;
            const wasOut = order.stock_state === 'deducted';
            let oversold: unknown[] = [];
            let restore: Parameters<typeof orderStock.restore>[2] | null = null;
            if (STOCK_OUT_STATUSES.includes(to)) {
                if (order.stock_state === 'awaiting_inspection') order.stock_state = 'deducted'; // undone cancel/return: goods never came back
                else if (!wasOut) oversold = (await orderStock.deduct(order, actor, input.allow_oversell, session)).oversold;
            } else if (to === 'cancelled') {
                if (wasOut && tracked) {
                    if (from === 'packed' && input.restock === undefined) {
                        throw onField('restock', 'Say whether the packed goods can go back into stock', 422, { code: 'RESTOCK_REQUIRED' });
                    }
                    if (from === 'packed' && input.restock) restore = { movement: 'cancel_restock', final_state: 'none', reason: input.remarks || 'Order cancelled' };
                    else order.stock_state = 'awaiting_inspection';
                } else order.stock_state = 'none';
            } else if (to === 'returned') {
                order.stock_state = tracked ? 'awaiting_inspection' : 'none';
            } else {
                if (order.stock_state === 'awaiting_inspection') throw conflict('Inspect the returned goods first');
                if (wasOut) restore = { movement: 'pack_reverted', final_state: 'none', reason: input.remarks || 'Order moved back' };
                else order.stock_state = 'none';
            }
            // A packed order is complete; one that goes back is packed from the start again.
            for (const i of order.items) {
                if (to !== 'cancelled' && to !== 'returned') i.packed = STOCK_OUT_STATUSES.includes(to) ? i.quantity : 0;
                i.out_of_stock = false;
            }
            recordStatus(order, actor, to, input.remarks, override);
            if (restore) await orderStock.restore(order, actor, restore, session);
            else await order.save();
            await activityService.log(actor, 'order.status_changed', entity(order), {
                status: { from, to }, remarks: input.remarks, ...(override ? { override: true } : {}), ...(oversold.length ? { oversold } : {}),
            }, session);
            const costChanges = diff(costsBefore, costs(), ['actual_expense', 'margin']);
            if (Object.keys(costChanges).length) await activityService.log(actor, 'shipping.expense_updated', entity(order), costChanges, session);
            return { from, order_number: order.order_number };
        });
        if (done) publish('order.status_changed', { order_id: id, order_number: done.order_number, from: done.from, to });
        return this.canSee(actor, id).then((visible) => (visible ? this.get(actor, id) : null));
    },

    /** After somebody looked at returned goods: good pieces go back on the shelf, the rest is written off. */
    async inspect(actor: Actor, id: string, input: { lines: { variant: string; restock: number }[]; notes: string }) {
        await this.assertVisible(actor, id);
        await withOrder(id, async (order, session) => {
            if (order.stock_state !== 'awaiting_inspection') throw conflict('There is nothing to inspect on this order');
            const expected = orderStock.trackedLines(order);
            for (const { item, quantity } of expected) {
                const line = input.lines.find((l) => l.variant === String(item.variant));
                if (!line) throw onField(`lines.${String(item.variant)}`, `Enter how many ${item.product_name} can go back into stock`);
                if (line.restock > quantity) throw onField(`lines.${String(item.variant)}`, `Only ${quantity} of ${item.product_name} were in this order`);
            }
            await orderStock.restore(order, actor, {
                movement: order.status === 'cancelled' ? 'cancel_restock' : 'return_restock', final_state: 'inspected', reason: input.notes || 'Inspected',
                lines: input.lines.map((l) => ({ variant: new Types.ObjectId(l.variant), restock: l.restock })),
            }, session);
            await activityService.log(actor, 'order.inspected', entity(order), {
                lines: expected.map(({ item, quantity }) => ({ sku: item.sku, quantity, restocked: input.lines.find((l) => l.variant === String(item.variant))!.restock })), notes: input.notes,
            }, session);
        });
        return this.get(actor, id);
    },

    async assign(actor: Actor, id: string, userId: string | null) {
        await this.assertVisible(actor, id);
        const user = userId ? await activeUser(userId) : null;
        await withOrder(id, async (order, session) => {
            order.assigned_to = (user?._id ?? null) as any;
            await order.save();
            await activityService.log(actor, 'order.assigned', entity(order), { assigned_to: user?.name ?? null }, session);
        });
        return this.get(actor, id);
    },

    /** Marks one product while packing. Stock itself goes down once, when the whole order is packed. */
    async packItem(actor: Actor, id: string, itemId: string, input: { state: 'open' | 'packed' | 'out_of_stock'; packed: number }) {
        await this.assertVisible(actor, id);
        await withOrder(id, async (order, session) => {
            if (order.status !== 'packing') throw conflict('Products can only be marked while the order is being packed');
            const item = order.items.find((i) => String(i._id) === itemId);
            if (!item) throw notFound('Product');
            const out = input.state === 'out_of_stock';
            if (out && input.packed >= item.quantity) throw onField('packed', `At most ${item.quantity - 1}, because the rest is out of stock`, 422);
            const packed = out ? input.packed : input.state === 'packed' ? item.quantity : 0;
            if (item.packed === packed && item.out_of_stock === out) return;
            item.packed = packed;
            item.out_of_stock = out;
            await order.save();
            await activityService.log(actor, 'order.item_packed', entity(order), { product: item.product_name, sku: item.sku, state: input.state, packed, quantity: item.quantity }, session);
        });
        return this.get(actor, id);
    },

    async addPackingNote(actor: Actor, id: string, text: string) {
        await this.assertVisible(actor, id);
        await withOrder(id, async (order, session) => {
            order.packing_notes.push({ _id: new Types.ObjectId(), text, by: actor.id as any, by_name: actor.name, at: new Date() });
            await order.save();
            await activityService.log(actor, 'order.packing_note', entity(order), { text }, session);
        });
        return this.get(actor, id);
    },
};

/** Plain copy of the audited fields, taken before and after an edit. */
const snapshot = (o: OrderDoc) => ({
    pickup: Boolean(o.pickup),
    delivery_address: JSON.parse(JSON.stringify(o.delivery_address)),
    order_date: o.order_date.toISOString(),
    is_custom: o.is_custom,
    items: o.items.map((i) => ({ sku: i.sku, quantity: i.quantity, unit_price: i.unit_price, customised: i.customisation.required, links: i.links.map((l) => l.url), files: i.files.length })),
    customisation: JSON.parse(JSON.stringify(o.items.map((i) => i.customisation))),
    final_product_amount: o.final_product_amount,
    discount: o.discount,
    shipping_charged: o.shipping_charged,
    total_amount: o.total_amount,
    internal_notes: o.internal_notes,
});
