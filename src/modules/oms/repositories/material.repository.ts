import type { ClientSession } from 'mongoose';
import OmsMaterial, { OmsMaterialMovement, type IOmsMaterial, type IOmsMaterialMovement } from '../models/OmsMaterial.js';
import type { DateRange } from '../utils/dates.js';
import { containsRegex, type PageQuery } from '../utils/query.js';
import { stockRow } from './stock-row.js';

const LOW = { is_active: true, $expr: { $lte: ['$stock', '$low_stock_threshold'] } };

export const materialRepository = {
    ...stockRow<IOmsMaterial>(OmsMaterial),
    findById: (id: unknown, session?: ClientSession) => OmsMaterial.findById(id).session(session ?? null).lean<IOmsMaterial>(),
    findMany: (ids: unknown[], session?: ClientSession) => OmsMaterial.find({ _id: { $in: ids } }).session(session ?? null).lean<IOmsMaterial[]>(),
    async create(data: Partial<IOmsMaterial>, session?: ClientSession) {
        const [made] = await OmsMaterial.create([data], { session });
        return made.toObject() as IOmsMaterial;
    },
    update: (id: string, set: Partial<IOmsMaterial>) => OmsMaterial.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean<IOmsMaterial>(),
    countLow: () => OmsMaterial.countDocuments(LOW),
    async list(q: PageQuery & { search?: string; low?: boolean; inactive?: boolean }, sort: Record<string, 1 | -1>) {
        const filter: Record<string, any> = q.low ? { ...LOW } : { is_active: !q.inactive };
        if (q.search?.trim()) filter.name = containsRegex(q.search);
        const [items, total] = await Promise.all([
            OmsMaterial.find(filter).sort(sort).collation({ locale: 'en' }).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsMaterial[]>(),
            OmsMaterial.countDocuments(filter),
        ]);
        return { items, total };
    },

    findMovement: (key: string, session?: ClientSession) => OmsMaterialMovement.findOne({ idempotency_key: key }).session(session ?? null).lean<IOmsMaterialMovement>(),
    async createPending(data: Partial<IOmsMaterialMovement>, session?: ClientSession) {
        await OmsMaterialMovement.create([{ ...data, state: 'pending' }], { session });
    },
    markApplied: (key: string, prev: number, next: number, session?: ClientSession) =>
        OmsMaterialMovement.findOneAndUpdate({ idempotency_key: key }, { $set: { state: 'applied', previous_stock: prev, new_stock: next, quantity: next - prev } }, { new: true, session }).lean<IOmsMaterialMovement>(),
    dropPending: (key: string, session?: ClientSession) => OmsMaterialMovement.deleteOne({ idempotency_key: key, state: 'pending' }, { session }),
    /** Everything the current pack did (or was about to do) for an order. */
    packMovements: (order: unknown, cycle: number) => OmsMaterialMovement.find({ order, stock_cycle: cycle, type: 'order_packed' }).lean<IOmsMaterialMovement[]>(),
    /** Takes a change back as if it never happened, so the same key can be used again. */
    async undo(m: IOmsMaterialMovement) {
        await OmsMaterial.updateOne({ _id: m.material, 'recent_ops.key': m.idempotency_key }, { $inc: { stock: -m.quantity }, $pull: { recent_ops: { key: m.idempotency_key } } });
        await OmsMaterialMovement.deleteOne({ _id: m._id });
    },
    async listMovements(q: PageQuery & { search?: string; type?: string; material?: string; range?: DateRange }) {
        const filter: Record<string, any> = { state: 'applied' };
        if (q.type) filter.type = q.type;
        if (q.material) filter.material = q.material;
        if (q.range) filter.created_at = q.range;
        if (q.search?.trim()) {
            const rx = containsRegex(q.search);
            filter.$or = [{ material_name: rx }, { supplier: rx }, { product_name: rx }, { order_number: rx }, { reason: rx }, { employee_name: rx }];
        }
        const [items, total] = await Promise.all([
            OmsMaterialMovement.find(filter).sort({ created_at: -1, _id: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsMaterialMovement[]>(),
            OmsMaterialMovement.countDocuments(filter),
        ]);
        return { items, total };
    },
};
