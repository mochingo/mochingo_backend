import type { ClientSession, Model } from 'mongoose';

const KEEP_OPS = 200;
export type StockChange = { delta: number } | { setTo: number };
interface StockHolder { stock: number; recent_ops: { key: string; prev: number; next: number }[] }

/** Changing a stock number safely, for every collection that keeps `stock` and `recent_ops` on its rows. */
export const stockRow = <T extends StockHolder>(model: Model<T>) => ({
    /**
     * One atomic step on the row: checks availability, changes the stock and records the operation key together.
     * Returns null when the key was already used or there is not enough stock.
     */
    async changeStock(id: unknown, key: string, change: StockChange, allowNegative: boolean, session?: ClientSession) {
        const filter: Record<string, any> = { _id: id, 'recent_ops.key': { $ne: key } };
        if ('delta' in change && change.delta < 0 && !allowNegative) filter.stock = { $gte: -change.delta };
        const next = 'delta' in change ? { $add: ['$stock', change.delta] } : { $literal: change.setTo };
        const doc = await model.findOneAndUpdate(
            filter as any,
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
        ).select('+recent_ops').lean<StockHolder>();
        return doc?.recent_ops.find((o) => o.key === key) ?? null;
    },
    async findOp(id: unknown, key: string, session?: ClientSession) {
        const doc = await model.findById(id).select('+recent_ops').session(session ?? null).lean<StockHolder>();
        return { exists: Boolean(doc), stock: doc?.stock ?? 0, op: doc?.recent_ops.find((o) => o.key === key) ?? null };
    },
});
