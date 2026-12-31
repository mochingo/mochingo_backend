import type { ClientSession } from 'mongoose';
import OmsOrderDraft, { type IOmsOrderDraft } from '../models/OmsOrderDraft.js';

type Filter = Record<string, unknown>;
export const draftRepository = {
    list: (scope: Filter) => OmsOrderDraft.find(scope).sort({ created_at: 1 }).limit(500).lean<IOmsOrderDraft[]>(),
    count: (scope: Filter) => OmsOrderDraft.countDocuments(scope),
    findOne: (filter: Filter) => OmsOrderDraft.findOne(filter).lean<IOmsOrderDraft>(),
    create: (data: Partial<IOmsOrderDraft>) => OmsOrderDraft.create(data),
    update: (id: unknown, set: Partial<IOmsOrderDraft>) => OmsOrderDraft.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean<IOmsOrderDraft>(),
    remove: (id: unknown, session?: ClientSession) => OmsOrderDraft.deleteOne({ _id: id }, { session }),
};
