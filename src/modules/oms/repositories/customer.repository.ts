import { Types } from 'mongoose';
import OmsCustomer, { type IOmsCustomer } from '../models/OmsCustomer.js';
import OmsOrder from '../models/OmsOrder.js';
import { VOID_STATUSES } from '../constants/order.constants.js';
import { containsRegex, type PageQuery } from '../utils/query.js';

export interface CustomerTotals {
    customer: Types.ObjectId;
    currency: string;
    orders: number;
    purchases: number;
    paid: number;
    outstanding: number;
}

export const customerRepository = {
    findById: (id: string) => OmsCustomer.findById(id).lean<IOmsCustomer>(),
    findByWhatsapp: (whatsapp: string) => OmsCustomer.findOne({ whatsapp }).lean<IOmsCustomer>(),
    create: (data: Partial<IOmsCustomer>) => OmsCustomer.create(data),
    update: (id: string, set: Partial<IOmsCustomer>) =>
        OmsCustomer.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean<IOmsCustomer>(),

    async list(q: PageQuery & { search?: string; type?: string; country?: string }, sort: Record<string, 1 | -1>) {
        const filter: Record<string, any> = {};
        if (q.type) filter.type = q.type;
        if (q.country) filter.country = q.country;
        if (q.search?.trim()) {
            const rx = containsRegex(q.search);
            const digits = q.search.replace(/\D/g, '').replace(/^0+/, '');
            filter.$or = [{ name: rx }, { email: rx }, { city: rx }, { business_name: rx }, { business_category: rx }, ...(digits.length >= 3 ? [{ whatsapp: containsRegex(digits) }] : [])];
        }
        const [items, total] = await Promise.all([
            OmsCustomer.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsCustomer[]>(),
            OmsCustomer.countDocuments(filter),
        ]);
        return { items, total };
    },

    /** One row per customer and currency. Cancelled and returned orders are left out. */
    totals: (ids: Types.ObjectId[]) =>
        OmsOrder.aggregate<CustomerTotals>([
            { $match: { customer: { $in: ids }, status: { $nin: VOID_STATUSES } } },
            {
                $group: {
                    _id: { customer: '$customer', currency: '$currency' },
                    orders: { $sum: 1 },
                    purchases: { $sum: '$total_amount' },
                    paid: { $sum: '$amount_paid' },
                    outstanding: { $sum: { $max: ['$balance', 0] } },
                },
            },
            { $project: { _id: 0, customer: '$_id.customer', currency: '$_id.currency', orders: 1, purchases: 1, paid: 1, outstanding: 1 } },
            { $sort: { currency: 1 } },
        ]),
    countOrders: (id: string) => OmsOrder.countDocuments({ customer: id }),
};
