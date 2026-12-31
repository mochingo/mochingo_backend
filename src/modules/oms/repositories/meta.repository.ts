import type { ClientSession } from 'mongoose';
import OmsActivityLog, { type IOmsActivityLog } from '../models/OmsActivityLog.js';
import OmsCourier, { type IOmsCourier } from '../models/OmsCourier.js';
import { OmsFile, OmsSettings, type IOmsFile, type IOmsSettings } from '../models/OmsMeta.js';
import type { PageQuery } from '../utils/query.js';

export const activityRepository = {
    async add(entry: Partial<IOmsActivityLog>, session?: ClientSession) {
        await OmsActivityLog.create([entry], { session });
    },
    async list(filter: Record<string, unknown>, q: PageQuery) {
        const [items, total] = await Promise.all([
            OmsActivityLog.find(filter).sort({ at: -1, _id: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsActivityLog[]>(),
            OmsActivityLog.countDocuments(filter),
        ]);
        return { items, total };
    },
    actions: () => OmsActivityLog.distinct('action'),
};

export const courierRepository = {
    list: () => OmsCourier.find().sort({ is_active: -1, name: 1 }).lean<IOmsCourier[]>(),
    findById: (id: unknown) => OmsCourier.findById(id).lean<IOmsCourier>(),
    create: (data: Partial<IOmsCourier>) => OmsCourier.create(data),
    update: (id: string, set: Partial<IOmsCourier>) => OmsCourier.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean<IOmsCourier>(),
};

export const settingsRepository = {
    get: () => OmsSettings.findById('main').lean<IOmsSettings>(),
    update: (set: Partial<IOmsSettings>) => OmsSettings.findByIdAndUpdate('main', { $set: set }, { new: true, runValidators: true }).lean<IOmsSettings>(),
};

export const fileRepository = {
    create: (data: Partial<IOmsFile>) => OmsFile.create(data),
    findById: (id: string) => OmsFile.findById(id).select('+storage_key').lean<IOmsFile>(),
    findMany: (ids: unknown[], session?: ClientSession) => OmsFile.find({ _id: { $in: ids } }).session(session ?? null).lean<IOmsFile[]>(),
    forOrder: (orderId: unknown) => OmsFile.find({ order: orderId }).lean<IOmsFile[]>(),
    attach: (ids: unknown[], set: Partial<IOmsFile>, session?: ClientSession) => OmsFile.updateMany({ _id: { $in: ids } }, { $set: set }, { session }),
    remove: (id: unknown) => OmsFile.deleteOne({ _id: id }),
    /** Exactly these files belong to the unfinished order now. The others are free again and cleaned up later. */
    async keepFor(draft: unknown, ids: unknown[], session?: ClientSession) {
        await OmsFile.updateMany({ draft, _id: { $nin: ids } }, { $set: { draft: null } }, { session });
        if (ids.length) await OmsFile.updateMany({ _id: { $in: ids } }, { $set: { draft: draft as any } }, { session });
    },
    /** Uploaded but never used. */
    abandoned: (before: Date) => OmsFile.find({ order: null, product: null, draft: null, created_at: { $lt: before } }).select('+storage_key').limit(100).lean<IOmsFile[]>(),
};
