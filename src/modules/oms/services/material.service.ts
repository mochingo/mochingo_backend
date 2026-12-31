import type { ClientSession, Types } from 'mongoose';
import type { MaterialMovementType } from '../constants/order.constants.js';
import type { IOmsMaterial, IOmsMaterialMovement } from '../models/OmsMaterial.js';
import { materialRepository } from '../repositories/material.repository.js';
import type { StockChange } from '../repositories/stock-row.js';
import { can, type Actor } from '../types/index.js';
import { runAtomic } from '../utils/atomic.js';
import { dateRange } from '../utils/dates.js';
import { diff } from '../utils/diff.js';
import { roundMoney } from '../utils/money.js';
import { nameKey } from '../utils/name-key.js';
import { conflict, forbidden, notFound, onField } from '../utils/oms-error.js';
import { parseSort, toPage, type PageQuery } from '../utils/query.js';
import { activityService } from './activity.service.js';
import { settingsService } from './settings.service.js';

export interface MaterialUse { material: string; quantity: number }
interface MaterialOp {
    key: string;
    material: Pick<IOmsMaterial, '_id' | 'name' | 'unit'>;
    change: StockChange;
    type: MaterialMovementType;
    actor: { id: unknown; name: string };
    currency: string;
    allowNegative?: boolean;
    /** The input that gets the message when there is not enough. */
    field?: string;
    more?: Partial<IOmsMaterialMovement>;
}

/** The only function that changes material stock. The same three repeatable steps as `applyStock` for products. */
export const applyMaterial = async (op: MaterialOp, session?: ClientSession): Promise<IOmsMaterialMovement> => {
    const existing = await materialRepository.findMovement(op.key, session);
    if (existing?.state === 'applied') return existing;
    if (!existing) {
        await materialRepository.createPending({
            ...op.more, idempotency_key: op.key, material: op.material._id, material_name: op.material.name, unit: op.material.unit, type: op.type,
            quantity: 'delta' in op.change ? op.change.delta : 0, currency: op.currency, employee: op.actor.id as any, employee_name: op.actor.name,
        }, session);
    }
    let done = await materialRepository.changeStock(op.material._id, op.key, op.change, Boolean(op.allowNegative), session);
    if (!done) {
        const state = await materialRepository.findOp(op.material._id, op.key, session);
        done = state.op;
        if (!done) {
            await materialRepository.dropPending(op.key, session);
            if (!state.exists) throw notFound('Raw material');
            const message = `Only ${Math.max(0, state.stock)} ${op.material.unit} of ${op.material.name} left`;
            throw op.field ? onField(op.field, message, 409) : conflict(message);
        }
    }
    return (await materialRepository.markApplied(op.key, done.prev, done.next, session))!;
};

const view = ({ name_key: _k, recent_ops: _o, ...m }: IOmsMaterial) => ({ ...m, low: m.stock <= m.low_stock_threshold });
const duplicate = (err: any): never => {
    throw err?.code === 11000 && err?.keyPattern?.name_key ? onField('name', 'This raw material is already in the list', 409) : err;
};
const entity = (m: IOmsMaterial) => ({ type: 'material', id: m._id, label: m.name });

/** For the activity log: "30 pieces NFC tags". */
export const materialsText = (taken: IOmsMaterialMovement[]) => taken.map((m) => `${-m.quantity} ${m.unit} ${m.material_name}`).join(', ');

export const materialService = {
    async list(q: PageQuery & { search?: string; low?: boolean; inactive?: boolean; sort?: string }) {
        const { items, total } = await materialRepository.list(q, parseSort(q.sort, { name: 'name', stock: 'stock' }, 'name'));
        return toPage(items.map(view), total, q);
    },
    countLow: () => materialRepository.countLow(),
    /** What was paid is only for people who record the purchases. */
    async movements(actor: Actor, q: PageQuery & { search?: string; type?: string; material?: string; from?: string; to?: string }) {
        const { timezone } = await settingsService.get();
        const { items, total } = await materialRepository.listMovements({ ...q, range: dateRange(q.from, q.to, timezone) });
        const costs = can(actor, 'inventory.adjust');
        return toPage(items.map(({ idempotency_key: _k, state: _s, cost, ...m }) => ({ ...m, ...(costs ? { cost } : {}) })), total, q);
    },

    async create(actor: Actor, { initial_stock = 0, supplier, cost, ...input }: Partial<IOmsMaterial> & { initial_stock?: number; supplier?: string; cost?: number }) {
        const { default_currency: currency } = await settingsService.get();
        const made = await runAtomic(async (session) => {
            const material = await materialRepository.create({ ...input, name_key: nameKey(input.name!) }, session);
            if (initial_stock > 0) await applyMaterial({ key: `initial:${String(material._id)}`, material, change: { delta: initial_stock }, type: 'purchase', actor, currency, field: 'initial_stock', more: { supplier, cost: roundMoney(cost!, currency) } }, session);
            await activityService.log(actor, 'material.created', entity(material), { stock: initial_stock, ...(supplier ? { supplier } : {}) }, session);
            return { ...material, stock: initial_stock };
        }).catch(duplicate);
        return view(made);
    },
    async update(actor: Actor, id: string, input: Partial<IOmsMaterial>) {
        const before = await materialRepository.findById(id);
        if (!before) throw notFound('Raw material');
        const after = (await Promise.resolve(materialRepository.update(id, { ...input, ...(input.name ? { name_key: nameKey(input.name) } : {}) })).catch(duplicate))!;
        await activityService.log(actor, 'material.updated', entity(after), diff(before, after, ['name', 'unit', 'low_stock_threshold', 'is_active']));
        return view(after);
    },

    /** Bought, used by hand, or counted. */
    async change(
        actor: Actor, id: string,
        input: { type: 'purchase' | 'used' | 'adjustment'; quantity?: number; counted_stock?: number; supplier?: string; cost?: number; reason: string; request_id: string }
    ) {
        const material = await materialRepository.findById(id);
        if (!material) throw notFound('Raw material');
        const { default_currency: currency } = await settingsService.get();
        const { type } = input;
        return runAtomic(async (session) => {
            const m = await applyMaterial({
                key: `manual:${actor.id}:${input.request_id}`, material, type, actor, currency, field: 'quantity',
                change: type === 'adjustment' ? { setTo: input.counted_stock! } : { delta: type === 'used' ? -input.quantity! : input.quantity! },
                more: { reason: input.reason, ...(type === 'purchase' ? { supplier: input.supplier, cost: roundMoney(input.cost!, currency) } : {}) },
            }, session);
            const action = { purchase: 'material.purchased', used: 'material.used', adjustment: 'material.counted' }[type];
            await activityService.log(actor, action, entity(material), { stock: { from: m.previous_stock, to: m.new_stock }, ...(m.supplier ? { supplier: m.supplier } : {}), reason: input.reason }, session);
            return { stock: m.new_stock, previous_stock: m.previous_stock };
        });
    },

    /**
     * Takes the chosen materials for finished pieces that are being added to the stock: all of them or none. Without a
     * transaction the ones already taken are put back when a later one is short.
     */
    async useFor(
        actor: Actor, key: string, uses: MaterialUse[],
        made: { product: Types.ObjectId; product_name: string; product_quantity: number }, session?: ClientSession
    ) {
        if (!can(actor, 'inventory.adjust')) throw forbidden('You may not deduct raw materials');
        if (made.product_quantity < 1) throw onField('initial_stock', 'Enter how many pieces were made, so raw materials can be deducted');
        const { default_currency: currency } = await settingsService.get();
        const taken: IOmsMaterialMovement[] = [];
        const undo = async () => {
            if (!session) for (const m of taken.reverse()) await materialRepository.undo(m);
        };
        try {
            for (const [i, use] of uses.entries()) {
                const material = await materialRepository.findById(use.material, session);
                if (!material) throw onField(`materials_used.${i}.material`, 'This raw material does not exist any more');
                taken.push(await applyMaterial({
                    key: `${key}:material:${use.material}`, material, change: { delta: -use.quantity }, type: 'used', actor, currency,
                    field: `materials_used.${i}.quantity`, more: { ...made },
                }, session));
            }
        } catch (err) {
            await undo();
            throw err;
        }
        return { taken, undo };
    },
};
