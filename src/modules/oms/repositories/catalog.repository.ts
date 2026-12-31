import { Types, type ClientSession } from 'mongoose';
import OmsCategory, { type IOmsCategory } from '../models/OmsCategory.js';
import OmsProduct, { OmsVariant, type IOmsProduct, type IOmsVariant } from '../models/OmsProduct.js';
import OmsOrder from '../models/OmsOrder.js';
import OmsInventoryMovement from '../models/OmsInventoryMovement.js';
import { containsRegex, type PageQuery } from '../utils/query.js';

export const categoryRepository = {
    list: () => OmsCategory.find().sort({ name: 1 }).lean<IOmsCategory[]>(),
    findById: (id: string) => OmsCategory.findById(id).lean<IOmsCategory>(),
    create: (data: Partial<IOmsCategory>) => OmsCategory.create(data),
    update: (id: string, set: Partial<IOmsCategory>) => OmsCategory.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean<IOmsCategory>(),
    remove: (id: string) => OmsCategory.deleteOne({ _id: id }),
    productCounts: () => OmsProduct.aggregate<{ _id: Types.ObjectId; count: number }>([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
};

export interface ProductQuery extends PageQuery { search?: string; category?: string; active?: boolean; favourite?: boolean; product_type?: string }

export const productRepository = {
    findById: (id: string | Types.ObjectId, session?: ClientSession) => OmsProduct.findById(id).session(session ?? null).lean<IOmsProduct>(),
    findMany: (ids: unknown[], session?: ClientSession) => OmsProduct.find({ _id: { $in: ids } }).session(session ?? null).lean<IOmsProduct[]>(),
    async create(data: Partial<IOmsProduct>, session?: ClientSession) {
        const [doc] = await OmsProduct.create([data], { session });
        return doc;
    },
    update: (id: string, set: Partial<IOmsProduct>, session?: ClientSession) =>
        OmsProduct.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true, session }).lean<IOmsProduct>(),
    remove: (id: string | Types.ObjectId, session?: ClientSession) => OmsProduct.deleteOne({ _id: id }, { session }),

    async list(q: ProductQuery, sort: Record<string, 1 | -1>) {
        const filter: Record<string, any> = {};
        if (q.category) filter.category = q.category;
        if (q.product_type) filter.product_type = q.product_type;
        if (q.active !== undefined) filter.is_active = q.active;
        // Products from before this field existed simply are not favourites.
        if (q.favourite !== undefined) filter.is_favourite = q.favourite ? true : { $ne: true };
        if (q.search?.trim()) {
            const rx = containsRegex(q.search);
            const viaVariant = await OmsVariant.distinct('product', { $or: [{ sku: rx }, { name: rx }] });
            filter.$or = [{ name: rx }, { sku: rx }, { _id: { $in: viaVariant } }];
        }
        const [items, total] = await Promise.all([
            OmsProduct.find(filter).sort(sort).skip((q.page - 1) * q.limit).limit(q.limit).lean<IOmsProduct[]>(),
            OmsProduct.countDocuments(filter),
        ]);
        return { items, total };
    },
    usingAsPart: (variants: unknown[]) => OmsProduct.findOne({ 'parts.variant': { $in: variants } }).lean<IOmsProduct>(),
    async isUsed(id: string) {
        const [order, movement] = await Promise.all([
            OmsOrder.exists({ 'items.product': id }),
            OmsInventoryMovement.exists({ product: id }),
        ]);
        return Boolean(order || movement);
    },
};

export const variantRepository = {
    findById: (id: string | Types.ObjectId, session?: ClientSession) => OmsVariant.findById(id).session(session ?? null).lean<IOmsVariant>(),
    findMany: (ids: unknown[], session?: ClientSession) => OmsVariant.find({ _id: { $in: ids } }).session(session ?? null).lean<IOmsVariant[]>(),
    forProducts: (ids: unknown[], session?: ClientSession) =>
        OmsVariant.find({ product: { $in: ids } }).session(session ?? null).sort({ created_at: 1, _id: 1 }).lean<IOmsVariant[]>(),
    async create(data: Partial<IOmsVariant>, session?: ClientSession) {
        const [doc] = await OmsVariant.create([data], { session });
        return doc;
    },
    update: (id: unknown, set: Partial<IOmsVariant>, session?: ClientSession) =>
        OmsVariant.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true, session }).lean<IOmsVariant>(),
    remove: (id: unknown, session?: ClientSession) => OmsVariant.deleteOne({ _id: id }, { session }),
    removeForProduct: (productId: unknown, session?: ClientSession) => OmsVariant.deleteMany({ product: productId }, { session }),
    async isUsed(id: unknown) {
        const [order, movement] = await Promise.all([OmsOrder.exists({ 'items.variant': id }), OmsInventoryMovement.exists({ variant: id })]);
        return Boolean(order || movement);
    },
    /** SKUs are unique across products and variants together. A default variant shares its own product's SKU. */
    async skuTaken(sku: string, ignore: { product?: unknown; variant?: unknown } = {}) {
        const value = sku.trim().toUpperCase();
        const [product, variant] = await Promise.all([
            OmsProduct.exists({ sku: value, ...(ignore.product ? { _id: { $ne: ignore.product } } : {}) }),
            OmsVariant.exists({
                sku: value,
                ...(ignore.variant ? { _id: { $ne: ignore.variant } } : {}),
                ...(ignore.product && !ignore.variant ? { product: { $ne: ignore.product } } : {}),
            }),
        ]);
        return Boolean(product || variant);
    },
};
