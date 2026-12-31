import type { Model } from 'mongoose';
import { OmsOrderSource, OmsSalesPerson, type IOmsOrderSource, type IOmsSalesPerson } from '../models/OmsSales.js';

const repository = <T extends IOmsOrderSource>(model: Model<T>) => ({
    list: () => model.find().sort({ is_active: -1, name: 1 }).lean<T[]>(),
    findById: (id: unknown) => model.findById(id).lean<T>(),
    create: async (data: Partial<T>) => (await model.create(data)).toObject() as unknown as T,
    update: (id: string, set: Partial<T>) => model.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean<T>(),
});
export const salesPersonRepository = repository<IOmsSalesPerson>(OmsSalesPerson);
export const orderSourceRepository = repository<IOmsOrderSource>(OmsOrderSource);
