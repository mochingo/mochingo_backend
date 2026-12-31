import type { ClientSession, Types } from 'mongoose';
import type { MovementType } from '../constants/order.constants.js';
import type { IOmsInventoryMovement } from '../models/OmsInventoryMovement.js';
import type { IStockTask, OrderDoc, StockState } from '../models/OmsOrder.js';
import { productRepository, variantRepository } from '../repositories/catalog.repository.js';
import { inventoryRepository } from '../repositories/inventory.repository.js';
import type { Actor } from '../types/index.js';
import { runAtomic } from '../utils/atomic.js';
import { dateRange } from '../utils/dates.js';
import { conflict, notFound, OmsError, onField } from '../utils/oms-error.js';
import { parseSort, toPage, type PageQuery } from '../utils/query.js';
import { activityService } from './activity.service.js';
import { settingsService } from './settings.service.js';

interface Employee { id: unknown; name: string }
interface StockOp {
    key: string;
    item: { product: Types.ObjectId; variant: Types.ObjectId; product_name: string; variant_name: string; sku: string };
    change: { delta: number } | { setTo: number };
    type: MovementType;
    employee: Employee;
    reason?: string;
    order?: { id: Types.ObjectId; number: string; cycle: number };
    allowNegative?: boolean;
}

/**
 * The only function that changes stock. Three steps, each safe to repeat:
 *   1. write the history row as "pending" under a unique key,
 *   2. change the stock and stamp the key on the variant in one atomic update,
 *   3. complete the history row with the before/after numbers.
 * Whatever step a crash happens at, running it again with the same key finishes the job without moving stock twice.
 */
const applyStock = async (op: StockOp, session?: ClientSession): Promise<IOmsInventoryMovement> => {
    const existing = await inventoryRepository.findByKey(op.key, session);
    if (existing?.state === 'applied') return existing;
    if (!existing) {
        await inventoryRepository.createPending(
            {
                idempotency_key: op.key, ...op.item, type: op.type, quantity: 'delta' in op.change ? op.change.delta : 0,
                order: op.order?.id ?? null, order_number: op.order?.number ?? '', stock_cycle: op.order?.cycle ?? null,
                employee: op.employee.id as any, employee_name: op.employee.name, reason: op.reason ?? '',
            },
            session
        );
    }
    let done = await inventoryRepository.changeStock(op.item.variant, op.key, op.change, Boolean(op.allowNegative), session);
    if (!done) {
        const state = await inventoryRepository.findOp(op.item.variant, op.key, session);
        done = state.op;
        if (!done) {
            await inventoryRepository.dropPending(op.key, session);
            if (!state.exists) throw notFound(`Stock item ${op.item.sku}`);
            throw conflict(`Not enough stock of ${op.item.product_name} (${op.item.sku}): ${state.stock} available`);
        }
    }
    return (await inventoryRepository.markApplied(op.key, done.prev, done.next, done.next - done.prev, session))!;
};

/** Pieces per variant in an order (the same variant can be on several lines). */
const trackedLines = (order: OrderDoc) => {
    const lines = new Map<string, { item: StockOp['item']; quantity: number }>();
    for (const i of order.items) {
        if (!i.track_stock) continue;
        const line = lines.get(String(i.variant));
        if (line) line.quantity += i.quantity;
        else {
            lines.set(String(i.variant), {
                item: { product: i.product, variant: i.variant, product_name: i.product_name, variant_name: i.variant_name, sku: i.sku },
                quantity: i.quantity,
            });
        }
    }
    return [...lines.values()];
};
const orderRef = (o: OrderDoc) => ({ id: o._id, number: o.order_number, cycle: o.stock_cycle });
const opKey = (o: OrderDoc, what: string, variant: unknown) => `order:${String(o._id)}:${o.stock_cycle}:${what}:${String(variant)}`;

/** Puts back whatever the unfinished pack took. */
const rollbackPack = async (order: OrderDoc, employee: Employee) => {
    for (const m of await inventoryRepository.packMovements(order._id, order.stock_cycle)) {
        const { op } = await inventoryRepository.findOp(m.variant, m.idempotency_key);
        if (m.state === 'pending') {
            if (!op) {
                await inventoryRepository.dropPending(m.idempotency_key);
                continue;
            }
            await inventoryRepository.markApplied(m.idempotency_key, op.prev, op.next, op.next - op.prev);
        }
        await applyStock({
            key: opKey(order, 'revert', m.variant), type: 'pack_reverted', employee, order: orderRef(order), allowNegative: true,
            item: { product: m.product, variant: m.variant, product_name: m.product_name, variant_name: m.variant_name, sku: m.sku },
            change: { delta: Math.abs(m.quantity || (op ? op.next - op.prev : 0)) }, reason: 'Packing did not complete',
        });
    }
    order.stock_task = null;
    order.stock_state = 'none';
    order.stock_cycle += 1;
    await order.save();
};

/** Carries out a restore that is described on the order. Safe to repeat. */
const finishRestore = async (order: OrderDoc, task: IStockTask, session?: ClientSession) => {
    const employee = { id: task.by, name: task.by_name };
    for (const { item, quantity } of trackedLines(order)) {
        const restock = task.lines.find((l) => String(l.variant) === String(item.variant))?.restock ?? 0;
        const common = { item, employee, order: orderRef(order), allowNegative: true };
        if (restock > 0) {
            await applyStock({ ...common, key: opKey(order, 'restore', item.variant), type: task.movement, change: { delta: restock }, reason: task.reason }, session);
        }
        if (restock < quantity) {
            await applyStock({
                ...common, key: opKey(order, 'writeoff', item.variant), type: 'write_off', change: { delta: 0 },
                reason: `${quantity - restock} of ${quantity} not put back. ${task.reason}`.trim(),
            }, session);
        }
    }
    order.stock_task = null;
    order.stock_state = task.final_state;
    order.stock_cycle += 1;
    await order.save();
};

/** Stock side of the order workflow. Callers hold the order's lock. */
export const orderStock = {
    /** Deducts stock for the whole order, or changes nothing. Saves the order. */
    async deduct(order: OrderDoc, actor: Actor, allowOversell: boolean, session?: ClientSession) {
        const lines = trackedLines(order);
        const stock = new Map((await variantRepository.findMany(lines.map((l) => l.item.variant), session)).map((v) => [String(v._id), v.stock]));
        const short = lines
            .map((l) => ({ sku: l.item.sku, name: l.item.product_name, variant: l.item.variant_name, needed: l.quantity, available: stock.get(String(l.item.variant)) ?? 0 }))
            .filter((l) => l.available < l.needed);
        if (short.length && !allowOversell) {
            throw conflict(`Not enough stock: ${short.map((s) => `${s.sku} needs ${s.needed}, has ${s.available}`).join('; ')}`, { code: 'INSUFFICIENT_STOCK', lines: short });
        }
        const employee = { id: actor.id, name: actor.name };
        if (!session) {
            order.stock_task = { kind: 'pack', movement: 'order_packed', lines: [], final_state: 'none', reason: '', by: actor.id as any, by_name: actor.name };
            await order.save();
        }
        try {
            for (const { item, quantity } of lines) {
                await applyStock({
                    key: opKey(order, 'pack', item.variant), item, change: { delta: -quantity }, type: 'order_packed', employee,
                    order: orderRef(order), allowNegative: allowOversell,
                    reason: short.some((s) => s.sku === item.sku) ? 'Oversell allowed' : '',
                }, session);
            }
        } catch (err) {
            if (!session) await rollbackPack(order, employee);
            throw err;
        }
        order.stock_task = null;
        order.stock_state = 'deducted';
        return { oversold: short };
    },

    /**
     * Returns stock to the shelf. The caller has already put its own changes (status, history) on `order`; without a
     * transaction they are saved together with the task, so a crash can only leave work that recovery finishes.
     */
    async restore(
        order: OrderDoc, actor: Actor,
        options: { movement: MovementType; lines?: { variant: unknown; restock: number }[]; final_state: StockState; reason: string },
        session?: ClientSession
    ) {
        const task: IStockTask = {
            kind: 'restore', movement: options.movement, final_state: options.final_state, reason: options.reason, by: actor.id as any, by_name: actor.name,
            lines: (options.lines ?? trackedLines(order).map((l) => ({ variant: l.item.variant, restock: l.quantity }))) as IStockTask['lines'],
        };
        if (!session) {
            order.stock_task = task;
            await order.save();
        }
        await finishRestore(order, task, session);
    },

    /** Settles what a crash left behind. Must run before anything else touches the order. */
    async recover(order: OrderDoc) {
        const task = order.stock_task;
        if (!task) return;
        console.warn(`OMS: recovering unfinished stock ${task.kind} on ${order.order_number}`);
        if (task.kind === 'pack') await rollbackPack(order, { id: task.by, name: task.by_name });
        else await finishRestore(order, task);
    },
    trackedLines,
};

export const inventoryService = {
    async list(q: PageQuery & { search?: string; category?: string; low?: boolean; sort?: string }) {
        const sort = parseSort(q.sort, { product: 'product_name', sku: 'sku', stock: 'stock' }, 'product');
        // The rows have no _id after the join; variant_id keeps paging stable instead.
        const { _id: dir, ...rest } = sort;
        const { items, total } = await inventoryRepository.listStock(q, { ...rest, variant_id: dir });
        return toPage(items, total, q);
    },
    lowStock: (limit = 10) => inventoryRepository.lowStock(limit),
    async movements(q: PageQuery & { search?: string; type?: string; variant?: string; product?: string; from?: string; to?: string }) {
        const { timezone } = await settingsService.get();
        const { items, total } = await inventoryRepository.listMovements({ ...q, range: dateRange(q.from, q.to, timezone) });
        return toPage(items.map(({ idempotency_key: _k, state: _s, ...m }) => m), total, q);
    },

    /** Opening stock, called when a product or variant is created. */
    async openingStock(actor: Actor, item: StockOp['item'], quantity: number, session?: ClientSession) {
        if (quantity <= 0) return;
        await applyStock({ key: `initial:${String(item.variant)}`, item, change: { delta: quantity }, type: 'initial', employee: actor, reason: 'Initial stock' }, session);
    },

    async change(
        actor: Actor, variantId: string,
        input: { type: 'initial' | 'addition' | 'adjustment'; quantity?: number; counted_stock?: number; reason: string; request_id?: string }
    ) {
        const variant = await variantRepository.findById(variantId);
        const product = variant && (await productRepository.findById(variant.product));
        if (!variant || !product) throw notFound('Product');
        if (!product.track_stock) throw new OmsError('Stock is not tracked for this product');
        if (input.type !== 'adjustment' && (input.quantity === undefined || input.quantity < 0)) throw onField('quantity', 'Enter how many pieces were added');
        if (input.type === 'adjustment' && input.reason.length < 3) throw onField('reason', 'Give a reason for the adjustment');
        if (input.type === 'initial' && (await inventoryRepository.hasMovements(variantId))) {
            throw conflict('This item already has stock history. Use "Add stock" or "Adjust" instead.');
        }
        const key = input.type === 'initial' ? `initial:${variantId}` : `manual:${actor.id}:${input.request_id ?? `${Date.now()}-${Math.random()}`}`;
        const item = { product: product._id, variant: variant._id, product_name: product.name, variant_name: variant.name, sku: variant.sku };
        return runAtomic(async (session) => {
            const movement = await applyStock({
                key, item, type: input.type, employee: actor, reason: input.reason,
                change: input.counted_stock !== undefined ? { setTo: input.counted_stock } : { delta: input.quantity! },
            }, session);
            await activityService.log(actor, input.type === 'adjustment' ? 'stock.adjusted' : 'stock.added', { type: 'product', id: product._id, label: `${product.name} (${variant.sku})` }, {
                stock: { from: movement.previous_stock, to: movement.new_stock }, reason: input.reason,
            }, session);
            return { variant_id: variantId, stock: movement.new_stock, previous_stock: movement.previous_stock };
        });
    },
};
