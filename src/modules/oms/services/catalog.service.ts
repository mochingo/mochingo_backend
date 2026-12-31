import type { ClientSession, Types } from 'mongoose';
import type { IOmsCategory } from '../models/OmsCategory.js';
import type { IOmsProduct, IOmsVariant } from '../models/OmsProduct.js';
import { categoryRepository, productRepository, variantRepository, type ProductQuery } from '../repositories/catalog.repository.js';
import { fileRepository } from '../repositories/meta.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import type { Actor } from '../types/index.js';
import { runAtomic } from '../utils/atomic.js';
import { diff } from '../utils/diff.js';
import { roundMoney } from '../utils/money.js';
import { nameKey } from '../utils/name-key.js';
import { conflict, notFound, onField } from '../utils/oms-error.js';
import { parseSort, toPage } from '../utils/query.js';
import { freeSku, productSku, variantSku } from '../utils/sku.js';
import { activityService } from './activity.service.js';
import { fileService } from './file.service.js';
import { inventoryService } from './inventory.service.js';
import { materialService, materialsText, type MaterialUse } from './material.service.js';
import { assertNoPart, canMake, checkParts, partsOf, partsText, type PartInput } from './parts.service.js';
import { settingsService } from './settings.service.js';

interface VariantInput {
    sku?: string;
    attributes: { name: string; value: string }[];
    price?: number | null;
    low_stock_threshold?: number;
    is_active?: boolean;
    initial_stock?: number;
}
type ProductInput = Partial<Omit<IOmsProduct, 'category' | 'images' | 'parts'>> & {
    parts?: PartInput[]; category?: string; images?: string[]; low_stock_threshold?: number; initial_stock?: number; variants?: VariantInput[]; materials_used?: MaterialUse[];
};

const variantName = (attributes: { name: string; value: string }[]) => attributes.map((a) => a.value).join(' / ');
const PRODUCT_FIELDS = ['name', 'sku', 'category', 'description', 'images', 'default_price', 'currency', 'product_type', 'is_active', 'is_favourite', 'track_stock'];
const VARIANT_FIELDS = ['sku', 'attributes', 'price', 'low_stock_threshold', 'is_active'];

export const categoryService = {
    async list() {
        const [items, counts] = await Promise.all([categoryRepository.list(), categoryRepository.productCounts()]);
        return items.map(({ name_key: _k, ...c }) => ({ ...c, product_count: counts.find((n) => String(n._id) === String(c._id))?.count ?? 0 }));
    },
    async create(actor: Actor, input: Partial<IOmsCategory>) {
        const created = await categoryRepository.create({ ...input, name_key: nameKey(input.name!) }).catch(duplicateName);
        await activityService.log(actor, 'category.created', { type: 'category', id: created._id, label: created.name });
        return created.toObject();
    },
    async update(actor: Actor, id: string, input: Partial<IOmsCategory>) {
        const before = await categoryRepository.findById(id);
        if (!before) throw notFound('Category');
        const after = (await categoryRepository.update(id, { ...input, ...(input.name ? { name_key: nameKey(input.name) } : {}) }).catch(duplicateName))!;
        await activityService.log(actor, 'category.updated', { type: 'category', id, label: after.name }, diff(before, after, ['name', 'description', 'is_active']));
        return after;
    },
    async remove(actor: Actor, id: string) {
        const category = await categoryRepository.findById(id);
        if (!category) throw notFound('Category');
        const used = (await categoryRepository.productCounts()).find((n) => String(n._id) === id);
        if (used) throw conflict(`${used.count} product(s) use this category. Move them first, or deactivate the category.`);
        await categoryRepository.remove(id);
        await activityService.log(actor, 'category.deleted', { type: 'category', id, label: category.name });
    },
};
const duplicateName = (err: any): never => {
    throw err?.code === 11000 ? onField('name', 'A category with this name already exists', 409) : err;
};

const itemOf = (p: { _id: Types.ObjectId; name: string }, v: { _id: Types.ObjectId; name: string; sku: string }) => ({
    product: p._id, variant: v._id, product_name: p.name, variant_name: v.name, sku: v.sku,
});

const visibleVariants = (p: IOmsProduct, variants: IOmsVariant[]) =>
    variants.filter((v) => String(v.product) === String(p._id) && v.is_default === !p.has_variants);

const withVariants = async (products: IOmsProduct[]) => {
    const [variants, categories, made] = await Promise.all([variantRepository.forProducts(products.map((p) => p._id)), categoryRepository.list(), partsOf(products)]);
    return products.map((p) => {
        const own = visibleVariants(p, variants).map((v) => ({
            ...v, price: v.price ?? p.default_price, own_price: v.price, low: p.track_stock && v.is_active && v.stock <= v.low_stock_threshold,
        }));
        const parts = made.get(String(p._id)) ?? [];
        return {
            ...p,
            parts,
            /** Only for products made from parts: how many the parts are enough for. */
            can_make: parts.length ? canMake(parts) : null,
            is_favourite: p.is_favourite ?? false,
            category_name: categories.find((c) => String(c._id) === String(p.category))?.name ?? '',
            variants: own,
            total_stock: own.reduce((sum, v) => sum + v.stock, 0),
            low_stock: own.some((v) => v.low),
        };
    });
};

const assertSku = async (sku: string, ignore: { product?: unknown; variant?: unknown } = {}, field = 'sku') => {
    if (await variantRepository.skuTaken(sku, ignore)) throw onField(field, `SKU ${sku.toUpperCase()} is already in use`, 409);
};
/** What is made from parts has no stock of its own. */
const assertMade = async (parts: PartInput[], type: string | undefined, self?: string) => {
    if (type !== 'physical') throw onField('parts', 'Only physical products can be made from parts');
    await checkParts(parts, self);
};
const assertCategory = async (id: string) => {
    if (!(await categoryRepository.findById(id))) throw onField('category', 'Choose a valid category');
};

export const productService = {
    async list(q: ProductQuery & { sort?: string }) {
        const sort = parseSort(q.sort, { name: 'name', sku: 'sku', price: 'default_price', created_at: 'created_at', favourite: 'is_favourite' }, 'name');
        const { items, total } = await productRepository.list(q, sort);
        return toPage(await withVariants(items), total, q);
    },
    async get(id: string) {
        const product = await productRepository.findById(id);
        if (!product) throw notFound('Product');
        return (await withVariants([product]))[0];
    },

    async create(actor: Actor, input: ProductInput) {
        const { variants: given = [], initial_stock = 0, low_stock_threshold, images = [], materials_used = [], ...fields } = input;
        await assertCategory(fields.category!);
        if (fields.parts?.length) {
            await assertMade(fields.parts, fields.product_type);
            fields.track_stock = false;
        }
        // SKUs somebody typed come first; the ones made here step aside for them.
        const used = new Set([fields.sku, ...given.map((v) => v.sku)].filter(Boolean).map((s) => s!.toUpperCase()));
        const make = async (base: string) => {
            const made = await freeSku(base, async (s) => used.has(s) || Boolean(await variantRepository.skuTaken(s)));
            used.add(made);
            return made;
        };
        fields.sku ||= await make(productSku(fields.name!));
        const variants: (VariantInput & { sku: string })[] = [];
        for (const v of given) variants.push({ ...v, sku: v.sku || (await make(variantSku(fields.sku, v.attributes.map((a) => a.value)))) });
        const skus = [fields.sku, ...variants.map((v) => v.sku)].map((s) => s.toUpperCase());
        const skuField = (i: number) => (i ? `variants.${i - 1}.sku` : 'sku');
        const repeated = skus.findIndex((s, i) => skus.indexOf(s) !== i);
        if (repeated > 0) throw onField(skuField(repeated), `SKU ${skus[repeated]} is used twice in this product`, 409);
        for (const [i, sku] of skus.entries()) await assertSku(sku, {}, skuField(i));
        await fileService.check(actor, images, { product: null });
        const { default_low_stock_threshold: fallback } = await settingsService.get();
        const price = (n: number | null | undefined) => (n === null || n === undefined ? null : roundMoney(n, fields.currency!));

        const id = await runAtomic(async (session) => {
            const product = await productRepository.create(
                { ...fields, images, default_price: price(fields.default_price)!, has_variants: variants.length > 0, created_by: actor.id } as any, session
            );
            let used: Awaited<ReturnType<typeof materialService.useFor>> | null = null;
            try {
                const rows: (VariantInput & { sku: string })[] = variants.length ? variants : [{ sku: fields.sku!, attributes: [], low_stock_threshold, initial_stock }];
                if (materials_used.length) {
                    used = await materialService.useFor(actor, `made:${String(product._id)}`, materials_used, {
                        product: product._id, product_name: product.name, product_quantity: product.track_stock ? rows.reduce((sum, v) => sum + (v.initial_stock ?? 0), 0) : 0,
                    }, session);
                }
                for (const v of rows) {
                    const variant = await variantRepository.create({
                        product: product._id, sku: v.sku, attributes: v.attributes, name: variantName(v.attributes), price: price(v.price),
                        low_stock_threshold: v.low_stock_threshold ?? low_stock_threshold ?? fallback, is_active: v.is_active ?? true, is_default: !variants.length,
                    }, session);
                    if (product.track_stock) await inventoryService.openingStock(actor, itemOf(product, variant), v.initial_stock ?? 0, session);
                }
                await fileRepository.attach(images, { product: product._id }, session);
            } catch (err) {
                if (!session) {
                    await used?.undo();
                    await variantRepository.removeForProduct(product._id);
                    await productRepository.remove(product._id);
                }
                throw err;
            }
            await activityService.log(actor, 'product.created', { type: 'product', id: product._id, label: product.name }, { sku: product.sku, ...(used ? { materials_used: materialsText(used.taken) } : {}) }, session);
            return String(product._id);
        });
        return this.get(id);
    },

    async update(actor: Actor, id: string, input: ProductInput) {
        const before = await productRepository.findById(id);
        if (!before) throw notFound('Product');
        const { low_stock_threshold, ...set } = input;
        if (!set.sku) delete set.sku;
        if (set.category) await assertCategory(set.category);
        const type = set.product_type ?? before.product_type;
        const parts = set.parts ?? before.parts ?? [];
        if (parts.length) {
            if (set.parts || set.product_type) await assertMade(parts.map((p) => ({ material: p.material && String(p.material), variant: p.variant && String(p.variant), quantity: p.quantity })), type, id);
            set.track_stock = false;
        }
        if (before.track_stock && set.track_stock === false) {
            await assertNoPart((await variantRepository.forProducts([id])).map((v) => v._id), parts.length ? 'parts' : 'track_stock');
        }
        if (set.sku) await assertSku(set.sku, { product: id });
        if (set.images) await fileService.check(actor, set.images, { product: id });
        if (set.default_price !== undefined) set.default_price = roundMoney(set.default_price, set.currency ?? before.currency);
        await runAtomic(async (session) => {
            const after = (await productRepository.update(id, set as any, session))!;
            const main = (await variantRepository.forProducts([id], session)).find((v) => v.is_default);
            const changes = diff(before, after, PRODUCT_FIELDS);
            if (set.parts) {
                const text = async (p: IOmsProduct) => partsText((await partsOf([p], session)).get(id) ?? []);
                Object.assign(changes, diff({ parts: await text(before) }, { parts: await text(after) }, ['parts']));
            }
            if (main && (set.sku || low_stock_threshold !== undefined)) {
                await variantRepository.update(main._id, { ...(set.sku ? { sku: set.sku } : {}), ...(low_stock_threshold !== undefined ? { low_stock_threshold } : {}) }, session);
                if (low_stock_threshold !== undefined && low_stock_threshold !== main.low_stock_threshold) {
                    changes.low_stock_threshold = { from: main.low_stock_threshold, to: low_stock_threshold };
                }
            }
            if (set.images) await fileRepository.attach(set.images, { product: after._id }, session);
            if (Object.keys(changes).length) await activityService.log(actor, 'product.updated', { type: 'product', id, label: after.name }, changes, session);
        });
        return this.get(id);
    },

    async remove(actor: Actor, id: string) {
        const product = await productRepository.findById(id);
        if (!product) throw notFound('Product');
        if (await productRepository.isUsed(id)) throw conflict('This product has orders or stock history, so it cannot be deleted. Deactivate it instead.');
        await assertNoPart((await variantRepository.forProducts([id])).map((v) => v._id));
        await runAtomic(async (session?: ClientSession) => {
            await variantRepository.removeForProduct(id, session);
            await productRepository.remove(id, session);
            await activityService.log(actor, 'product.deleted', { type: 'product', id, label: product.name }, { sku: product.sku }, session);
        });
    },

    async addVariant(actor: Actor, id: string, input: VariantInput & { materials_used?: MaterialUse[] }) {
        const product = await productRepository.findById(id);
        if (!product) throw notFound('Product');
        if (input.sku) await assertSku(input.sku);
        const sku = input.sku || (await freeSku(variantSku(product.sku, input.attributes.map((a) => a.value)), async (s) => Boolean(await variantRepository.skuTaken(s))));
        const existing = await variantRepository.forProducts([id]);
        const main = product.has_variants ? undefined : existing.find((v) => v.is_default);
        if (main) {
            await assertNoPart([main._id]);
            if (product.track_stock && main.stock !== 0) throw conflict('Set the current stock of this product to 0 first, then add variants and enter stock for each one.');
            if (await orderRepository.count({ 'items.variant': main._id, status: { $in: ['order_created', 'customising', 'packing'] } })) {
                throw conflict('Open orders still use this product without a variant. Finish or edit them first.');
            }
        }
        const { default_low_stock_threshold } = await settingsService.get();
        await runAtomic(async (session) => {
            const variant = await variantRepository.create({
                product: product._id, sku, attributes: input.attributes, name: variantName(input.attributes),
                price: input.price === null || input.price === undefined ? null : roundMoney(input.price, product.currency),
                low_stock_threshold: input.low_stock_threshold ?? default_low_stock_threshold, is_active: input.is_active ?? true,
            }, session);
            let used: Awaited<ReturnType<typeof materialService.useFor>> | null = null;
            if (input.materials_used?.length) {
                try {
                    used = await materialService.useFor(actor, `made:${String(variant._id)}`, input.materials_used, {
                        product: product._id, product_name: `${product.name}, ${variant.name}`, product_quantity: product.track_stock ? input.initial_stock ?? 0 : 0,
                    }, session);
                } catch (err) {
                    if (!session) await variantRepository.remove(variant._id);
                    throw err;
                }
            }
            if (main) {
                await productRepository.update(id, { has_variants: true }, session);
                await variantRepository.update(main._id, { is_active: false }, session);
            }
            if (product.track_stock) await inventoryService.openingStock(actor, itemOf(product, variant), input.initial_stock ?? 0, session);
            await activityService.log(actor, 'product.variant_added', { type: 'product', id, label: product.name }, { sku: variant.sku, name: variant.name, ...(used ? { materials_used: materialsText(used.taken) } : {}) }, session);
        });
        return this.get(id);
    },

    async updateVariant(actor: Actor, id: string, variantId: string, input: Partial<VariantInput>) {
        const [product, before] = await Promise.all([productRepository.findById(id), variantRepository.findById(variantId)]);
        if (!product || !before || String(before.product) !== id || before.is_default) throw notFound('Variant');
        if (input.sku) await assertSku(input.sku, { variant: variantId });
        const set: Partial<IOmsVariant> = { ...input };
        if (!set.sku) delete set.sku;
        if (input.attributes) {
            if (!input.attributes.length) throw onField('attributes', 'A variant needs at least one attribute');
            set.name = variantName(input.attributes);
        }
        if (typeof input.price === 'number') set.price = roundMoney(input.price, product.currency);
        const after = (await variantRepository.update(variantId, set))!;
        const changes = diff(before, after, VARIANT_FIELDS);
        if (Object.keys(changes).length) await activityService.log(actor, 'product.variant_updated', { type: 'product', id, label: `${product.name} (${after.sku})` }, changes);
        return this.get(id);
    },

    async removeVariant(actor: Actor, id: string, variantId: string) {
        const product = await this.get(id);
        const variant = product.variants.find((v) => String(v._id) === variantId && !v.is_default);
        if (!variant) throw notFound('Variant');
        if (product.variants.length === 1) throw conflict('A product with variants needs at least one. Deactivate the product instead.');
        if (await variantRepository.isUsed(variantId)) throw conflict('This variant has orders or stock history. Deactivate it instead.');
        await assertNoPart([variantId]);
        await variantRepository.remove(variantId);
        await activityService.log(actor, 'product.variant_deleted', { type: 'product', id, label: product.name }, { sku: variant.sku });
        return this.get(id);
    },
};
