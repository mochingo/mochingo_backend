import type { ClientSession, Types } from 'mongoose';
import type { MaterialMovementType, MovementType } from '../constants/order.constants.js';
import type { IOmsInventoryMovement } from '../models/OmsInventoryMovement.js';
import type { IStockTask, OrderDoc, StockState } from '../models/OmsOrder.js';
import { productRepository, variantRepository } from '../repositories/catalog.repository.js';
import { inventoryRepository } from '../repositories/inventory.repository.js';
import { materialRepository } from '../repositories/material.repository.js';
import type { Actor } from '../types/index.js';
import { runAtomic } from '../utils/atomic.js';
import { dateRange } from '../utils/dates.js';
import { conflict, notFound, OmsError, onField } from '../utils/oms-error.js';
import { parseSort, toPage, type PageQuery } from '../utils/query.js';
import { activityService } from './activity.service.js';
import { applyMaterial, materialService, materialsText, type MaterialUse } from './material.service.js';
import { partsOf } from './parts.service.js';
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

interface StockLine {
    /** For a raw material `variant` is its id. */
    item: StockOp['item'];
    /** Set for raw materials only: what one is called. */
    unit?: string;
    quantity: number;
    /** The ordered products this is a part of. */
    made: { product: Types.ObjectId; name: string; quantity: number }[];
}
/**
 * Pieces an order takes from the stock, once per variant or raw material (it can be on several lines). A product that
 * is made while packing counts as its parts.
 */
const trackedLines = (order: OrderDoc) => {
    const lines = new Map<string, StockLine>();
    const add = (item: StockOp['item'], quantity: number, unit?: string, made?: StockLine['made'][number]) => {
        const line = lines.get(String(item.variant)) ?? { item, unit, quantity: 0, made: [] };
        line.quantity += quantity;
        if (made) line.made.push(made);
        lines.set(String(item.variant), line);
    };
    for (const i of order.items) {
        for (const p of i.parts ?? []) {
            add(
                { product: p.product!, variant: (p.material ?? p.variant)!, product_name: p.name, variant_name: p.variant_name, sku: p.sku },
                p.quantity * i.quantity, p.material ? p.unit : undefined,
                { product: i.product, name: [i.product_name, i.variant_name].filter(Boolean).join(', '), quantity: i.quantity }
            );
        }
        if (i.track_stock && !i.parts?.length) add({ product: i.product, variant: i.variant, product_name: i.product_name, variant_name: i.variant_name, sku: i.sku }, i.quantity);
    }
    return [...lines.values()];
};
const madeText = (line: StockLine) => [...new Set(line.made.map((m) => m.name))].join(', ');
const orderRef = (o: OrderDoc) => ({ id: o._id, number: o.order_number, cycle: o.stock_cycle });
const opKey = (o: OrderDoc, what: string, variant: unknown) => `order:${String(o._id)}:${o.stock_cycle}:${what}:${String(variant)}`;

/** One stock change for an order, on the product or the raw material the line is about. */
const applyLine = async (
    order: OrderDoc, what: string, line: StockLine,
    op: Pick<StockOp, 'employee' | 'reason' | 'allowNegative'> & { delta: number; type: MovementType }, session?: ClientSession
) => {
    const { delta, ...rest } = op;
    const common = { ...rest, key: opKey(order, what, line.item.variant), change: { delta } };
    if (line.unit === undefined) {
        await applyStock({ ...common, item: line.item, order: orderRef(order) }, session);
        return;
    }
    const { default_currency: currency } = await settingsService.get();
    await applyMaterial({
        ...common, type: op.type as MaterialMovementType, actor: op.employee, currency, material: { _id: line.item.variant, name: line.item.product_name, unit: line.unit },
        more: {
            reason: op.reason ?? '', order: order._id, order_number: order.order_number, stock_cycle: order.stock_cycle,
            product: line.made[0].product, product_name: madeText(line), product_quantity: line.made.reduce((sum, m) => sum + m.quantity, 0),
        },
    }, session);
};

/** Puts back whatever the unfinished pack took. */
const rollbackPack = async (order: OrderDoc, employee: Employee) => {
    for (const m of await materialRepository.packMovements(order._id, order.stock_cycle)) await materialRepository.undo(m);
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
    for (const line of trackedLines(order)) {
        const { item, quantity } = line;
        const restock = task.lines.find((l) => String(l.variant) === String(item.variant))?.restock ?? 0;
        const common = { employee, allowNegative: true };
        if (restock > 0) await applyLine(order, 'restore', line, { ...common, type: task.movement, delta: restock, reason: task.reason }, session);
        if (restock < quantity) {
            await applyLine(order, 'writeoff', line, {
                ...common, type: 'write_off', delta: 0,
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
        const parts = await partsOf(await productRepository.findMany(order.items.map((i) => i.product), session), session);
        for (const i of order.items) i.parts = (parts.get(String(i.product)) ?? []).map(({ stock: _s, ...p }) => p);
        const lines = trackedLines(order);
        const ids = lines.map((l) => l.item.variant);
        const rows = [...(await variantRepository.findMany(ids, session)), ...(await materialRepository.findMany(ids, session))];
        const stock = new Map(rows.map((r) => [String(r._id), r.stock]));
        const short = lines
            .map((l) => ({ id: String(l.item.variant), sku: l.item.sku, name: l.item.product_name, variant: l.item.variant_name, needed: l.quantity, available: stock.get(String(l.item.variant)) ?? 0 }))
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
            for (const line of lines) {
                const reason = [line.made.length && line.unit === undefined && `Part of ${madeText(line)}`, short.some((s) => s.id === String(line.item.variant)) && 'Oversell allowed'];
                await applyLine(order, 'pack', line, { delta: -line.quantity, type: 'order_packed', employee, allowNegative: allowOversell, reason: reason.filter(Boolean).join('. ').slice(0, 500) }, session);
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
        input: { type: 'initial' | 'addition' | 'adjustment'; quantity?: number; counted_stock?: number; reason: string; request_id?: string; materials_used?: MaterialUse[] }
    ) {
        const variant = await variantRepository.findById(variantId);
        const product = variant && (await productRepository.findById(variant.product));
        if (!variant || !product) throw notFound('Product');
        if (product.parts?.length) throw new OmsError('This product is made from its parts when an order is packed, so it has no stock of its own');
        if (!product.track_stock) throw new OmsError('Stock is not tracked for this product');
        if (input.type !== 'adjustment' && (input.quantity === undefined || input.quantity < 0)) throw onField('quantity', 'Enter how many pieces were added');
        if (input.type === 'adjustment' && input.reason.length < 3) throw onField('reason', 'Give a reason for the adjustment');
        if (input.type === 'initial' && (await inventoryRepository.hasMovements(variantId))) {
            throw conflict('This item already has stock history. Use "Add stock" or "Adjust" instead.');
        }
        const key = input.type === 'initial' ? `initial:${variantId}` : `manual:${actor.id}:${input.request_id ?? `${Date.now()}-${Math.random()}`}`;
        const item = { product: product._id, variant: variant._id, product_name: product.name, variant_name: variant.name, sku: variant.sku };
        return runAtomic(async (session) => {
            // Sent again after the answer got lost: it is done, whatever the form says about materials now.
            const done = await inventoryRepository.findByKey(key, session);
            if (done?.state === 'applied') return { variant_id: variantId, stock: done.new_stock, previous_stock: done.previous_stock };
            const used = input.materials_used?.length
                ? await materialService.useFor(actor, key, input.materials_used, {
                    product: product._id, product_name: [product.name, variant.name].filter(Boolean).join(', '), product_quantity: input.quantity!,
                }, session)
                : null;
            let movement: IOmsInventoryMovement;
            try {
                movement = await applyStock({
                    key, item, type: input.type, employee: actor, reason: input.reason,
                    change: input.counted_stock !== undefined ? { setTo: input.counted_stock } : { delta: input.quantity! },
                }, session);
            } catch (err) {
                await used?.undo();
                throw err;
            }
            await activityService.log(actor, input.type === 'adjustment' ? 'stock.adjusted' : 'stock.added', { type: 'product', id: product._id, label: `${product.name} (${variant.sku})` }, {
                stock: { from: movement.previous_stock, to: movement.new_stock }, reason: input.reason,
                ...(used ? { materials_used: materialsText(used.taken) } : {}),
            }, session);
            return { variant_id: variantId, stock: movement.new_stock, previous_stock: movement.previous_stock };
        });
    },
};
