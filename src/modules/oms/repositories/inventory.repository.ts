import { Types, type ClientSession, type PipelineStage } from 'mongoose';
import { OmsVariant, type IOmsVariant } from '../models/OmsProduct.js';
import OmsInventoryMovement, { type IOmsInventoryMovement } from '../models/OmsInventoryMovement.js';
import { containsRegex, type PageQuery } from '../utils/query.js';
import type { DateRange } from '../utils/dates.js';

const KEEP_OPS = 200;

export interface StockRow {
    variant_id: Types.ObjectId;
    product_id: Types.ObjectId;
    product_name: string;
    variant_name: string;
    sku: string;
    stock: number;
    low_stock_threshold: number;
    low: boolean;
    category: Types.ObjectId;
    attributes: { name: string; value: string }[];
}

/** Sellable, stock-tracked variants joined with their product. */
const stockRows = (): PipelineStage[] => [
    { $match: { is_active: true } },
    { $lookup: { from: 'oms_products', localField: 'product', foreignField: '_id', as: 'p' } },
    { $unwind: '$p' },
    { $match: { 'p.is_active': true, 'p.track_stock': true } },
    {
        $project: {
            _id: 0, variant_id: '$_id', product_id: '$p._id', product_name: '$p.name', variant_name: '$name', sku: 1, stock: 1,
            low_stock_threshold: 1, category: '$p.category', attributes: 1, low: { $lte: ['$stock', '$low_stock_threshold'] },
        },
    },
];

export const inventoryRepository = {
    findByKey: (key: string, session?: ClientSession) => OmsInventoryMovement.findOne({ idempotency_key: key }).session(session ?? null).lean<IOmsInventoryMovement>(),
    async createPending(data: Partial<IOmsInventoryMovement>, session?: ClientSession) {
        await OmsInventoryMovement.create([{ ...data, state: 'pending' }], { session });
    },
    markApplied: (key: string, prev: number, next: number, quantity: number, session?: ClientSession) =>
        OmsInventoryMovement.findOneAndUpdate(
            { idempotency_key: key },
            { $set: { state: 'applied', previous_stock: prev, new_stock: next, quantity } },
            { new: true, session }
        ).lean<IOmsInventoryMovement>(),
    dropPending: (key: string, session?: ClientSession) => OmsInventoryMovement.deleteOne({ idempotency_key: key, state: 'pending' }, { session }),

    /**
     * One atomic step on the variant row: checks availability, changes the stock and records the operation key together.
     * Returns null when the key was already used or there is not enough stock.
     */
    async changeStock(variantId: unknown, key: string, change: { delta: number } | { setTo: number }, allowNegative: boolean, session?: ClientSession) {
        const filter: Record<string, any> = { _id: variantId, 'recent_ops.key': { $ne: key } };
        if ('delta' in change && change.delta < 0 && !allowNegative) filter.stock = { $gte: -change.delta };
        const next = 'delta' in change ? { $add: ['$stock', change.delta] } : { $literal: change.setTo };
        const doc = await OmsVariant.findOneAndUpdate(
            filter,
            [
                {
                    $set: {
                        stock: next,
                        recent_ops: {
                            $slice: [{ $concatArrays: [{ $ifNull: ['$recent_ops', []] }, [{ key: { $literal: key }, prev: '$stock', next }]] }, -KEEP_OPS],
                        },
                        updated_at: '$$NOW',
                    },
                },
            ],
            { new: true, session }
        ).select('+recent_ops').lean<IOmsVariant>();
        return doc?.recent_ops.find((o) => o.key === key) ?? null;
    },
    async findOp(variantId: unknown, key: string, session?: ClientSession) {
        const doc = await OmsVariant.findById(variantId).select('+recent_ops').session(session ?? null).lean<IOmsVariant>();
        return { exists: Boolean(doc), stock: doc?.stock ?? 0, op: doc?.recent_ops.find((o) => o.key === key) ?? null };
    },

    /** Everything the current pack did (or was about to do) for an order. */
    packMovements: (orderId: unknown, cycle: number, session?: ClientSession) =>
        OmsInventoryMovement.find({ order: orderId, stock_cycle: cycle, type: 'order_packed' }).session(session ?? null).lean<IOmsInventoryMovement[]>(),
    hasMovements: (variantId: unknown) => OmsInventoryMovement.exists({ variant: variantId }),

    async listStock(q: PageQuery & { search?: string; category?: string; low?: boolean }, sort: Record<string, 1 | -1>) {
        const match: Record<string, any> = {};
        if (q.low) match.low = true;
        if (q.category) match.category = new Types.ObjectId(q.category);
        if (q.search?.trim()) {
            const rx = containsRegex(q.search);
            match.$or = [{ product_name: rx }, { variant_name: rx }, { sku: rx }];
        }
        const [res] = await OmsVariant.aggregate<{ items: StockRow[]; total: { n: number }[] }>([
            ...stockRows(),
            { $match: match },
            { $facet: { items: [{ $sort: sort }, { $skip: (q.page - 1) * q.limit }, { $limit: q.limit }], total: [{ $count: 'n' }] } },
        ]);
        return { items: res?.items ?? [], total: res?.total[0]?.n ?? 0 };
    },
    async lowStock(limit: number) {
        const [res] = await OmsVariant.aggregate<{ items: StockRow[]; total: { n: number }[] }>([
            ...stockRows(),
            { $match: { low: true } },
            { $facet: { items: [{ $sort: { stock: 1, product_name: 1 } }, { $limit: limit }], total: [{ $count: 'n' }] } },
        ]);
        return { items: res?.items ?? [], total: res?.total[0]?.n ?? 0 };
    },
    async listMovements(q: PageQuery & { search?: string; type?: string; variant?: string; product?: string; range?: DateRange }) {
        const filter: Record<string, any> = { state: 'applied' };
        if (q.type) filter.type = q.type;
        if (q.variant) filter.variant = q.variant;
        if (q.product) filter.product = q.product;
        if (q.range) filter.created_at = q.range;
        if (q.search?.trim()) {
            const rx = containsRegex(q.search);
            filter.$or = [{ product_name: rx }, { sku: rx }, { order_number: rx }, { employee_name: rx }];
        }
        const [items, total] = await Promise.all([
            OmsInventoryMovement.find(filter).sort({ created_at: -1, _id: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsInventoryMovement[]>(),
            OmsInventoryMovement.countDocuments(filter),
        ]);
        return { items, total };
    },
};
