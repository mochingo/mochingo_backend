import type { ClientSession } from 'mongoose';
import OmsDeletedOrder, { type IOmsDeletedOrder } from '../models/OmsDeletedOrder.js';
import OmsOrder, { type IOmsOrder, type OrderDoc } from '../models/OmsOrder.js';
import { OmsCounter } from '../models/OmsMeta.js';
import type { PageQuery } from '../utils/query.js';

export const orderRepository = {
    /** Atomic increment, deliberately outside any transaction: a failed order leaves a gap, never a duplicate. */
    async nextNumber(): Promise<string> {
        const counter = await OmsCounter.findOneAndUpdate({ _id: 'order' }, { $inc: { seq: 1 } }, { new: true, upsert: true });
        return `MCH-${String(counter.seq).padStart(4, '0')}`;
    },
    async create(data: Partial<IOmsOrder>, session?: ClientSession): Promise<OrderDoc> {
        const [doc] = await OmsOrder.create([data], { session });
        return doc as OrderDoc;
    },
    findDoc: (id: unknown, session?: ClientSession) => OmsOrder.findById(id).session(session ?? null) as unknown as Promise<OrderDoc | null>,
    findOne: (filter: Record<string, unknown>) => OmsOrder.findOne(filter).lean<IOmsOrder>(),
    findByRequestId: (requestId: string) => OmsOrder.findOne({ request_id: requestId }).lean<IOmsOrder>(),

    async list(filter: Record<string, unknown>, sort: Record<string, 1 | -1>, q: PageQuery) {
        const [items, total] = await Promise.all([
            OmsOrder.find(filter)
                .select({ packing_notes: 0, internal_notes: 0, status_history: { $slice: -1 } })
                .sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsOrder[]>(),
            OmsOrder.countDocuments(filter),
        ]);
        return { items, total };
    },
    count: (filter: Record<string, unknown>) => OmsOrder.countDocuments(filter),

    recent: (filter: Record<string, unknown>, limit: number) => OmsOrder.find(filter).sort({ created_at: -1 }).limit(limit).lean<IOmsOrder[]>(),
    /** Every order that was added or moved in this time. */
    changedIn: (range: { $gte?: Date; $lt?: Date }) =>
        OmsOrder.find({ status_history: { $elemMatch: { at: range } } }).select('order_number customer_snapshot.name status pickup status_history currency total_amount').lean<IOmsOrder[]>(),

    /** Labels say nothing about the order itself, so its `updated_at` stays as it is. */
    labels: (filter: Record<string, unknown>, limit: number) =>
        OmsOrder.find(filter)
            .select('order_number customer_snapshot.name customer_snapshot.whatsapp customer_snapshot.business_name delivery_address status shipping.courier_name shipping.tracking_id label')
            .sort({ 'label.queued_at': 1, _id: 1 }).limit(limit).lean<IOmsOrder[]>(),
    setLabel: (filter: Record<string, unknown>, change: Record<string, unknown>) => OmsOrder.updateMany(filter, change, { timestamps: false }).then((r) => r.modifiedCount),

    acquireLock: (id: unknown, lockId: string, until: Date) =>
        OmsOrder.updateOne(
            { _id: id, $or: [{ lock: null }, { 'lock.until': { $lt: new Date() } }] },
            { $set: { lock: { id: lockId, until } } },
            { timestamps: false }
        ).then((r) => r.modifiedCount === 1),
    releaseLock: (id: unknown, lockId: string) =>
        OmsOrder.updateOne({ _id: id, 'lock.id': lockId }, { $set: { lock: null } }, { timestamps: false }),
    /** Safe to repeat after a crash: payments that were moved already stay in the copy. */
    async archive({ _id, payments, ...copy }: IOmsDeletedOrder, session?: ClientSession) {
        const before = await OmsDeletedOrder.findById(_id).session(session ?? null).lean<IOmsDeletedOrder>();
        const moved = before?.payments.filter((p) => !payments.some((x) => String(x._id) === String(p._id))) ?? [];
        await OmsDeletedOrder.updateOne({ _id }, { $set: { ...copy, payments: [...moved, ...payments] } }, { upsert: true, session });
    },
    remove: (id: unknown, session?: ClientSession) => OmsOrder.deleteOne({ _id: id }).session(session ?? null),
    exists: (id: unknown) => OmsOrder.exists({ _id: id }),
};
