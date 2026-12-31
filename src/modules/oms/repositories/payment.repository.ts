import { Types, type ClientSession } from 'mongoose';
import OmsPayment, { type IOmsPayment } from '../models/OmsPayment.js';
import type { PageQuery } from '../utils/query.js';

export const paymentRepository = {
    receivedByMethod: (range: unknown) =>
        OmsPayment.aggregate<{ currency: string; method: string; amount: number; payments: number }>([
            { $match: { status: 'successful', paid_at: range } as any },
            { $group: { _id: { currency: '$currency', method: '$method' }, amount: { $sum: '$amount' }, payments: { $sum: 1 } } },
            { $project: { _id: 0, currency: '$_id.currency', method: '$_id.method', amount: 1, payments: 1 } },
            { $sort: { currency: 1, amount: -1 } },
        ]),
    async create(data: Partial<IOmsPayment>, session?: ClientSession) {
        const [doc] = await OmsPayment.create([data], { session });
        return doc.toObject() as IOmsPayment;
    },
    findById: (id: string, session?: ClientSession) => OmsPayment.findById(id).session(session ?? null).lean<IOmsPayment>(),
    findByRequestId: (requestId: string) => OmsPayment.findOne({ request_id: requestId }).lean<IOmsPayment>(),
    forOrder: (orderId: unknown, session?: ClientSession) => OmsPayment.find({ order: orderId }).session(session ?? null).sort({ paid_at: 1, _id: 1 }).lean<IOmsPayment[]>(),
    /** Only a successful payment can be reversed, and only once. */
    reverse: (id: unknown, set: Partial<IOmsPayment>, session?: ClientSession) =>
        OmsPayment.findOneAndUpdate({ _id: id, status: 'successful' }, { $set: { ...set, status: 'reversed' } }, { new: true, session }).lean<IOmsPayment>(),
    undoReverse: (id: unknown) =>
        OmsPayment.updateOne({ _id: id }, { $set: { status: 'successful', reversed_at: null, reversed_by: null, reversed_by_name: '', reversal_reason: '' } }),
    async list(filter: Record<string, unknown>, sort: Record<string, 1 | -1>, q: PageQuery) {
        const [items, total, totals] = await Promise.all([
            OmsPayment.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsPayment[]>(),
            OmsPayment.countDocuments(filter),
            OmsPayment.aggregate<{ currency: string; amount: number; count: number }>([
                { $match: { $and: [filter, { status: 'successful' }] } },
                { $group: { _id: '$currency', amount: { $sum: '$amount' }, count: { $sum: 1 } } },
                { $project: { _id: 0, currency: '$_id', amount: 1, count: 1 } },
                { $sort: { currency: 1 } },
            ]),
        ]);
        return { items, total, totals };
    },
    /** Only when their order is deleted. They are kept in its copy. */
    removeForOrder: (orderId: unknown, session?: ClientSession) => OmsPayment.deleteMany({ order: orderId }).session(session ?? null),
    toId: (id: string) => new Types.ObjectId(id),
};
