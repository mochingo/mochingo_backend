import mongoose from 'mongoose';
import { IStore } from '../models/Store.js';
import type { IProductVariant } from '../models/StoreProduct.js';
import StoreMedia from '../models/StoreMedia.js';
import StoreCategory from '../models/StoreCategory.js';
import StoreBrand from '../models/StoreBrand.js';
import StoreProduct from '../models/StoreProduct.js';
import StoreFilterDef from '../models/StoreFilterDef.js';
import StoreBanner from '../models/StoreBanner.js';
import {
    ContentKind,
    StoreActor,
    assertCanCreate,
    assertEditable,
    assertFeature,
    audit,
    getFeatures,
    getLimits,
    getModel,
    markEdited,
} from './store-core.service.js';
import { loadMediaMap, MediaView } from './store-view.service.js';
import { storeMediaService } from './store-media.service.js';

export interface StoreCtx {
    store: IStore;
    actor: StoreActor;
    /** Admin only: skip plan limits and feature checks. */
    overrideLimits: boolean;
}

export const CONTENT_KINDS: ContentKind[] = ['products', 'categories', 'brands', 'filters', 'banners'];

const str = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max);
const isId = (v: unknown): v is string => typeof v === 'string' && mongoose.isValidObjectId(v);
const money = (v: unknown, label: string): number => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 100_000_000) throw new Error(`${label} must be a number, zero or more`);
    return Math.round(n * 100) / 100;
};
const dateOrNull = (v: unknown, label: string): Date | null => {
    if (v === null || v === undefined || v === '') return null;
    const d = new Date(String(v));
    if (Number.isNaN(d.getTime())) throw new Error(`${label} is not a valid date`);
    return d;
};

const ownedMedia = async (ctx: StoreCtx, id: unknown, purposes: string[]): Promise<mongoose.Types.ObjectId> => {
    if (!isId(id)) throw new Error('Upload an image first');
    const ok = await StoreMedia.exists({ _id: id, store_id: ctx.store._id, purpose: { $in: purposes } });
    if (!ok) throw new Error('That image is not available. Upload it again.');
    return new mongoose.Types.ObjectId(id);
};

const ownedRef = async (model: mongoose.Model<any>, ctx: StoreCtx, id: unknown, label: string): Promise<mongoose.Types.ObjectId | null> => {
    if (id === null || id === undefined || id === '') return null;
    if (!isId(id) || !(await model.exists({ _id: id, store_id: ctx.store._id }))) throw new Error(`Choose a ${label.toLowerCase()} from this store`);
    return new mongoose.Types.ObjectId(id);
};

// ─── Sanitizers (create when `existing` is undefined, patch otherwise) ───────

type Sanitizer = (body: any, ctx: StoreCtx, existing?: any) => Promise<Record<string, unknown>>;

const common = (body: any, out: Record<string, unknown>, existing?: any) => {
    if (body.sort_order !== undefined) out.sort_order = Math.floor(Number(body.sort_order) || 0);
    if (body.is_active !== undefined) out.is_active = Boolean(body.is_active);
    if (!existing && out.is_active === undefined) out.is_active = true;
};

const sanitizers: Record<ContentKind, Sanitizer> = {
    async categories(body, ctx, existing) {
        const out: Record<string, unknown> = {};
        if (!existing || body.name !== undefined) {
            out.name = str(body.name, 60);
            if (!out.name) throw new Error('Category name is required');
        }
        if (body.image_media_id !== undefined) out.image_media_id = body.image_media_id ? await ownedMedia(ctx, body.image_media_id, ['category']) : null;
        common(body, out, existing);
        return out;
    },

    async brands(body, _ctx, existing) {
        const out: Record<string, unknown> = {};
        if (!existing || body.name !== undefined) {
            out.name = str(body.name, 60);
            if (!out.name) throw new Error('Brand name is required');
        }
        common(body, out, existing);
        return out;
    },

    async filters(body, ctx, existing) {
        const out: Record<string, unknown> = {};
        if (!existing || body.name !== undefined) {
            out.name = str(body.name, 40);
            if (!out.name) throw new Error('Filter name is required');
        }
        const type = body.type !== undefined ? str(body.type, 10) : existing?.type || 'options';
        if (type !== 'options' && type !== 'range') throw new Error('Choose how this filter works');
        if (body.type !== undefined || !existing) out.type = type;
        if (body.unit !== undefined) out.unit = str(body.unit, 12);

        if (type === 'options') {
            if (!existing || body.options !== undefined || existing?.type === 'range') {
                const raw = Array.isArray(body.options) ? body.options : existing && existing.type !== 'range' ? existing.options : [];
                const options = Array.from(new Set(raw.map((o: unknown) => str(o, 40)).filter(Boolean))) as string[];
                if (!options.length) throw new Error('Add at least one option');
                if (options.length > 30) throw new Error('A filter can have up to 30 options');
                out.options = options;
                out.buckets = [];
            }
        } else if (!existing || body.buckets !== undefined || body.unit !== undefined || existing?.type !== 'range') {
            const unit = (out.unit ?? existing?.unit ?? '') as string;
            const raw = Array.isArray(body.buckets) ? body.buckets : existing?.type === 'range' ? existing.buckets : [];
            const buckets = (raw as { min: unknown; max: unknown }[]).map((r) => {
                const min = Number(r.min);
                const max = r.max === null || r.max === undefined || r.max === '' ? null : Number(r.max);
                if (!Number.isFinite(min) || min < 0 || (max !== null && (!Number.isFinite(max) || max <= min))) {
                    throw new Error('Each range needs a start and a larger end, like 100-200');
                }
                const label = max === null ? `${min}+` : `${min}\u2013${max}`;
                return { label: unit ? `${label} ${unit}` : label, min, max };
            });
            if (!buckets.length) throw new Error('Add at least one range, like 100-200');
            if (buckets.length > 20) throw new Error('A filter can have up to 20 ranges');
            out.buckets = buckets;
            out.options = [];
        }
        if (body.category_id !== undefined) out.category_id = await ownedRef(StoreCategory, ctx, body.category_id, 'Category');
        common(body, out, existing);
        return out;
    },

    async products(body, ctx, existing) {
        const out: Record<string, unknown> = {};
        if (!existing || body.name !== undefined) {
            out.name = str(body.name, 120);
            if (!out.name) throw new Error('Product name is required');
        }
        if (body.description !== undefined) out.description = str(body.description, 1500);
        if (!existing || body.price !== undefined) out.price = money(body.price, 'Price');
        if (body.category_id !== undefined) out.category_id = await ownedRef(StoreCategory, ctx, body.category_id, 'Category');
        if (body.brand_id !== undefined) out.brand_id = await ownedRef(StoreBrand, ctx, body.brand_id, 'Brand');
        if (body.in_stock !== undefined) out.in_stock = Boolean(body.in_stock);

        if (body.offer_price !== undefined) {
            if (body.offer_price === null || body.offer_price === '') out.offer_price = null;
            else {
                assertFeature(ctx.store, 'offer_price', ctx.actor.kind === 'admin' && ctx.overrideLimits);
                out.offer_price = money(body.offer_price, 'Offer price');
            }
        }
        const price = (out.price ?? existing?.price) as number;
        const offer = (out.offer_price !== undefined ? out.offer_price : existing?.offer_price) as number | null;
        if (offer !== null && offer !== undefined && offer >= price) throw new Error('Offer price must be lower than the price');

        if (body.image_ids !== undefined) {
            const ids = Array.isArray(body.image_ids) ? body.image_ids.map(String) : [];
            const unique = Array.from(new Set(ids));
            const canMulti = getFeatures(ctx.store).multi_images || (ctx.actor.kind === 'admin' && ctx.overrideLimits);
            const max = ctx.actor.kind === 'admin' && ctx.overrideLimits ? 20 : canMulti ? getLimits(ctx.store).max_images_per_product : 1;
            if (unique.length > max) throw new Error(`This store can have up to ${max} photo${max === 1 ? '' : 's'} per product`);
            const owned: mongoose.Types.ObjectId[] = [];
            for (const id of unique) owned.push(await ownedMedia(ctx, id, ['product']));
            out.image_ids = owned;
        }

        // Variants (size, colour, ...)
        let variants: IProductVariant[] | undefined;
        if (body.option_names !== undefined || body.variants !== undefined) {
            const names = (Array.isArray(body.option_names) ? body.option_names : existing?.option_names || []).map((n: unknown) => str(n, 30)).filter(Boolean) as string[];
            const optionNames = Array.from(new Set(names));
            if (optionNames.length > 3) throw new Error('A product can vary by up to 3 things, like size and colour');
            const rawVariants = Array.isArray(body.variants) ? body.variants : [];
            if (rawVariants.length > 60) throw new Error('A product can have up to 60 variants');
            if (rawVariants.length && !optionNames.length) throw new Error('Name what the variants differ by, like Size');
            const seen = new Set<string>();
            const built: IProductVariant[] = rawVariants.map((v: any): IProductVariant => {
                const options: Record<string, string> = {};
                for (const n of optionNames) {
                    const val = str(v?.options?.[n], 40);
                    if (!val) throw new Error(`Choose a ${n.toLowerCase()} for every variant`);
                    options[n] = val;
                }
                const key = optionNames.map((n) => `${n}:${options[n]}`).join('|');
                if (seen.has(key)) throw new Error('Two variants are the same. Remove the duplicate.');
                seen.add(key);
                const price = v?.price === null || v?.price === undefined || v?.price === '' ? null : money(v.price, 'Variant price');
                const offer = v?.offer_price === null || v?.offer_price === undefined || v?.offer_price === '' ? null : money(v.offer_price, 'Variant offer price');
                if (offer !== null) assertFeature(ctx.store, 'offer_price', ctx.actor.kind === 'admin' && ctx.overrideLimits);
                return { key, options, price, offer_price: offer, in_stock: v?.in_stock !== false };
            });
            variants = built;
            out.option_names = built.length ? optionNames : [];
            out.variants = built;
        } else if (body.in_stock !== undefined && existing?.variants?.length) {
            // The stock toggle on a product that has variants applies to all of them.
            variants = (existing.variants as IProductVariant[]).map((v) => ({ ...v, in_stock: Boolean(body.in_stock) }));
            out.variants = variants;
        }
        {
            const vs = (variants ?? existing?.variants ?? []) as IProductVariant[];
            const basePrice = (out.price ?? existing?.price) as number;
            const baseOffer = (out.offer_price !== undefined ? out.offer_price : existing?.offer_price) as number | null;
            const baseEff = baseOffer ?? basePrice;
            if (vs.length) {
                for (const v of vs) {
                    if (v.offer_price !== null && v.price !== null && v.offer_price >= v.price) throw new Error('A variant offer price must be lower than its price');
                }
                const effs = vs.map((v) => (v.price !== null ? v.offer_price ?? v.price : baseEff));
                out.min_price = Math.min(...effs);
                out.in_stock = vs.some((v) => v.in_stock);
            } else {
                out.min_price = baseEff;
            }
        }

        if (body.attributes !== undefined) {
            const defs = await StoreFilterDef.find({ store_id: ctx.store._id }).lean();
            const byId = new Map(defs.map((d) => [String(d._id), d]));
            const attrs: Record<string, string[]> = {};
            for (const [key, value] of Object.entries((body.attributes || {}) as Record<string, unknown>)) {
                const def = byId.get(key);
                if (!def) continue;
                if (def.type === 'range') {
                    const rawNum = Array.isArray(value) ? value[0] : value;
                    const n = Number(rawNum);
                    if (rawNum !== '' && rawNum !== null && rawNum !== undefined && Number.isFinite(n) && n >= 0) attrs[key] = [String(n)];
                    continue;
                }
                const picked = (Array.isArray(value) ? value : [value]).map((v) => str(v, 40)).filter((v) => def.options.includes(v));
                if (picked.length) attrs[key] = Array.from(new Set(picked));
            }
            out.attributes = attrs;
        }
        common(body, out, existing);
        return out;
    },

    async banners(body, ctx, existing) {
        const out: Record<string, unknown> = {};
        const admin = ctx.actor.kind === 'admin' && ctx.overrideLimits;
        if (!existing || body.image_media_id !== undefined) out.image_media_id = await ownedMedia(ctx, body.image_media_id, ['banner']);

        if (body.link_type !== undefined || body.link_target !== undefined || !existing) {
            const type = str(body.link_type ?? existing?.link_type ?? 'none', 20);
            if (!['none', 'product', 'category', 'url', 'whatsapp'].includes(type)) throw new Error('Choose where the banner should go');
            let target = str(body.link_target ?? (type === existing?.link_type ? existing?.link_target : ''), 500);
            if (type === 'none') target = '';
            else if (!target) throw new Error('Enter where the banner should go');
            if (type === 'product') await ownedRef(StoreProduct, ctx, target, 'Product');
            if (type === 'category') await ownedRef(StoreCategory, ctx, target, 'Category');
            if (type === 'url' && !/^https?:\/\//i.test(target)) throw new Error('The link must start with http:// or https://');
            out.link_type = type;
            out.link_target = target;
        }

        if (body.starts_at !== undefined) out.starts_at = dateOrNull(body.starts_at, 'Start date');
        if (body.ends_at !== undefined) out.ends_at = dateOrNull(body.ends_at, 'End date');
        const s = (out.starts_at ?? existing?.starts_at) as Date | null;
        const e = (out.ends_at ?? existing?.ends_at) as Date | null;
        if (s && e && e <= s) throw new Error('The end date must be after the start date');

        if (body.is_popup !== undefined) {
            out.is_popup = Boolean(body.is_popup);
            if (out.is_popup) assertFeature(ctx.store, 'popup_banner', admin);
        }
        if (body.popup_starts_at !== undefined) out.popup_starts_at = dateOrNull(body.popup_starts_at, 'Popup start');
        if (body.popup_ends_at !== undefined) out.popup_ends_at = dateOrNull(body.popup_ends_at, 'Popup end');
        const ps = (out.popup_starts_at ?? existing?.popup_starts_at) as Date | null;
        const pe = (out.popup_ends_at ?? existing?.popup_ends_at) as Date | null;
        if (ps && pe && pe <= ps) throw new Error('The popup end date must be after its start date');
        if (body.popup_seconds !== undefined) {
            const n = Math.floor(Number(body.popup_seconds) || 0);
            if (n < 0 || n > 60) throw new Error('Popup seconds must be between 0 and 60');
            out.popup_seconds = n;
        }
        common(body, out, existing);
        return out;
    },
};

// ─── Reads ───────────────────────────────────────────────────────────────────

const ID_FIELDS: Record<ContentKind, string[]> = {
    products: ['image_ids'],
    categories: ['image_media_id'],
    brands: [],
    filters: [],
    banners: ['image_media_id'],
};

export const presentItem = (kind: ContentKind, doc: any, media: Map<string, MediaView>) => {
    const o = typeof doc.toObject === 'function' ? doc.toObject() : doc;
    const out: Record<string, unknown> = { ...o, id: String(o._id) };
    delete out._id;
    delete out.__v;
    delete out.store_id;
    for (const f of ['category_id', 'brand_id']) if (out[f]) out[f] = String(out[f]);
    if (kind === 'products') {
        out.images = (o.image_ids || []).map((i: any) => media.get(String(i))).filter(Boolean);
        delete out.image_ids;
    }
    if (kind === 'categories' || kind === 'banners') {
        out.image = o.image_media_id ? media.get(String(o.image_media_id)) || null : null;
        delete out.image_media_id;
    }
    return out;
};

export const storeContentService = {
    async list(ctx: StoreCtx, kind: ContentKind, query: any = {}) {
        const filter: Record<string, unknown> = { store_id: ctx.store._id };
        let sort: Record<string, 1 | -1> = { sort_order: 1, created_at: 1 };
        let page = 1;
        let limit = 0;
        let total = 0;

        if (kind === 'products') {
            sort = { created_at: -1 };
            const search = str(query.search, 80);
            if (search) filter.name = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            if (isId(query.category_id)) filter.category_id = query.category_id;
            if (query.stock === 'out') filter.in_stock = false;
            if (query.stock === 'in') filter.in_stock = true;
            page = Math.max(1, Math.floor(Number(query.page) || 1));
            limit = Math.min(60, Math.max(1, Math.floor(Number(query.limit) || 30)));
        }
        const model = getModel(kind);
        total = await model.countDocuments(filter);
        let q = model.find(filter).sort(sort);
        if (limit) q = q.skip((page - 1) * limit).limit(limit);
        const docs = await q;
        const mediaIds = docs.flatMap((d: any) => ID_FIELDS[kind].flatMap((f) => (Array.isArray(d[f]) ? d[f] : [d[f]])));
        const media = await loadMediaMap(mediaIds);
        return {
            items: docs.map((d: any) => presentItem(kind, d, media)),
            total,
            page,
            pages: limit ? Math.max(1, Math.ceil(total / limit)) : 1,
        };
    },

    async create(ctx: StoreCtx, kind: ContentKind, body: any) {
        assertEditable(ctx.store, ctx.actor);
        await assertCanCreate(ctx.store, kind, ctx.actor, ctx.overrideLimits);
        const data = await sanitizers[kind](body || {}, ctx);
        const doc = await getModel(kind).create({ ...data, store_id: ctx.store._id, edited_by: ctx.actor.kind });
        if (kind === 'banners' && (data as any).is_popup) await this.unpinOthers(ctx, String(doc._id));
        await markEdited(ctx.store._id as mongoose.Types.ObjectId, ctx.actor);
        await audit(ctx.store._id as mongoose.Types.ObjectId, ctx.actor, `${kind}_created`, { id: String(doc._id), name: (data as any).name });
        return this.get(ctx, kind, String(doc._id));
    },

    async get(ctx: StoreCtx, kind: ContentKind, id: string) {
        if (!isId(id)) throw new Error('Not found');
        const doc = await getModel(kind).findOne({ _id: id, store_id: ctx.store._id });
        if (!doc) throw new Error('Not found');
        const media = await loadMediaMap(ID_FIELDS[kind].flatMap((f) => (Array.isArray((doc as any)[f]) ? (doc as any)[f] : [(doc as any)[f]])));
        return presentItem(kind, doc, media);
    },

    async update(ctx: StoreCtx, kind: ContentKind, id: string, body: any) {
        assertEditable(ctx.store, ctx.actor);
        if (!isId(id)) throw new Error('Not found');
        const model = getModel(kind);
        const existing = await model.findOne({ _id: id, store_id: ctx.store._id });
        if (!existing) throw new Error('Not found');
        const data = await sanitizers[kind](body || {}, ctx, existing);

        // Remove photos that were taken off the item so storage does not fill with orphans.
        const stale: mongoose.Types.ObjectId[] = [];
        if (kind === 'products' && data.image_ids) {
            const keep = new Set((data.image_ids as mongoose.Types.ObjectId[]).map(String));
            for (const old of existing.image_ids || []) if (!keep.has(String(old))) stale.push(old);
        }
        if ((kind === 'banners' || kind === 'categories') && data.image_media_id && String(data.image_media_id) !== String(existing.image_media_id) && existing.image_media_id) {
            stale.push(existing.image_media_id);
        }

        existing.set({ ...data, edited_by: ctx.actor.kind });
        await existing.save();
        if (kind === 'banners' && (data as any).is_popup) await this.unpinOthers(ctx, String(existing._id));
        await storeMediaService.remove(ctx.store._id as mongoose.Types.ObjectId, stale);
        await markEdited(ctx.store._id as mongoose.Types.ObjectId, ctx.actor);
        await audit(ctx.store._id as mongoose.Types.ObjectId, ctx.actor, `${kind}_updated`, { id, fields: Object.keys(data) });
        return this.get(ctx, kind, id);
    },

    /** Quick toggles used from the list screens. */
    async setStock(ctx: StoreCtx, id: string, inStock: boolean) {
        return this.update(ctx, 'products', id, { in_stock: inStock });
    },

    async remove(ctx: StoreCtx, kind: ContentKind, id: string) {
        assertEditable(ctx.store, ctx.actor);
        if (!isId(id)) throw new Error('Not found');
        const model = getModel(kind);
        const doc = await model.findOne({ _id: id, store_id: ctx.store._id });
        if (!doc) throw new Error('Not found');

        const mediaIds: mongoose.Types.ObjectId[] = [];
        if (kind === 'products') mediaIds.push(...(doc.image_ids || []));
        if ((kind === 'banners' || kind === 'categories') && doc.image_media_id) mediaIds.push(doc.image_media_id);

        // Detach references so nothing points at a deleted item.
        if (kind === 'categories') {
            await StoreProduct.updateMany({ store_id: ctx.store._id, category_id: doc._id }, { $set: { category_id: null } });
            await StoreFilterDef.updateMany({ store_id: ctx.store._id, category_id: doc._id }, { $set: { category_id: null } });
        }
        if (kind === 'brands') await StoreProduct.updateMany({ store_id: ctx.store._id, brand_id: doc._id }, { $set: { brand_id: null } });
        if (kind === 'filters') await StoreProduct.updateMany({ store_id: ctx.store._id }, { $unset: { [`attributes.${doc._id}`]: '' } });
        if (kind === 'products') {
            await StoreBanner.updateMany({ store_id: ctx.store._id, link_type: 'product', link_target: String(doc._id) }, { $set: { link_type: 'none', link_target: '' } });
        }

        await doc.deleteOne();
        await storeMediaService.remove(ctx.store._id as mongoose.Types.ObjectId, mediaIds);
        await markEdited(ctx.store._id as mongoose.Types.ObjectId, ctx.actor);
        await audit(ctx.store._id as mongoose.Types.ObjectId, ctx.actor, `${kind}_deleted`, { id, name: doc.name });
    },

    /** Only one banner can be the popup. */
    async unpinOthers(ctx: StoreCtx, keepId: string) {
        await StoreBanner.updateMany({ store_id: ctx.store._id, _id: { $ne: keepId }, is_popup: true }, { $set: { is_popup: false } });
    },

    // ─── Store profile and enquiry settings ───────────────────────────────
    async updateProfile(ctx: StoreCtx, body: any) {
        assertEditable(ctx.store, ctx.actor);
        const s = ctx.store;
        if (body.name !== undefined) {
            const name = str(body.name, 100);
            if (!name) throw new Error('Store name is required');
            s.name = name;
        }
        if (body.description !== undefined) s.description = str(body.description, 600);
        if (body.phone !== undefined) s.phone = String(body.phone).replace(/[^\d+]/g, '').slice(0, 20);
        if (body.whatsapp !== undefined) s.whatsapp = String(body.whatsapp).replace(/[^\d+]/g, '').slice(0, 20);
        if (body.address !== undefined) s.address = str(body.address, 300);
        if (body.currency !== undefined) {
            const c = String(body.currency).trim().toUpperCase();
            if (!/^[A-Z]{3}$/.test(c)) throw new Error('Currency must be a 3-letter code such as INR or USD');
            s.currency = c;
        }
        await s.save();
        await markEdited(s._id as mongoose.Types.ObjectId, ctx.actor);
        await audit(s._id as mongoose.Types.ObjectId, ctx.actor, 'profile_updated', { fields: Object.keys(body) });
    },

    /** Owner picks which built-in filter sections the store page shows. */
    async updateFilterDisplay(ctx: StoreCtx, body: any) {
        assertEditable(ctx.store, ctx.actor);
        const s = ctx.store;
        assertFeature(s, 'store_filters', ctx.actor.kind === 'admin' && ctx.overrideLimits);
        const f = s.settings.filters;
        for (const k of ['category', 'brand', 'price', 'availability'] as const) {
            if (body?.[k] !== undefined) f[k] = Boolean(body[k]);
        }
        s.markModified('settings');
        await s.save();
        await markEdited(s._id as mongoose.Types.ObjectId, ctx.actor);
        await audit(s._id as mongoose.Types.ObjectId, ctx.actor, 'filter_display_updated', { ...f });
    },

    async updateEnquiry(ctx: StoreCtx, body: any) {
        assertEditable(ctx.store, ctx.actor);
        const s = ctx.store;
        const admin = ctx.actor.kind === 'admin' && ctx.overrideLimits;
        assertFeature(s, 'whatsapp_enquiry', admin);
        const e = s.settings.enquiry;
        if (body.enabled !== undefined) e.enabled = Boolean(body.enabled);
        if (body.number !== undefined) {
            const n = String(body.number).replace(/\D/g, '');
            if (e.enabled && (n.length < 8 || n.length > 15)) throw new Error('Enter the WhatsApp number with country code, digits only');
            e.number = n;
        }
        if (body.template !== undefined) {
            const t = str(body.template, 300);
            if (!t) throw new Error('Write the message customers will send');
            e.template = t;
        }
        if (body.show_on_card !== undefined) e.show_on_card = Boolean(body.show_on_card);
        if (body.show_on_detail !== undefined) e.show_on_detail = Boolean(body.show_on_detail);
        if (body.floating !== undefined) e.floating = Boolean(body.floating);
        if (e.enabled && !e.number) throw new Error('Enter the WhatsApp number that should receive enquiries');
        s.markModified('settings');
        await s.save();
        await markEdited(s._id as mongoose.Types.ObjectId, ctx.actor);
        await audit(s._id as mongoose.Types.ObjectId, ctx.actor, 'enquiry_settings_updated', { enabled: e.enabled });
    },
};
