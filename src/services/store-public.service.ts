import mongoose from 'mongoose';
import Store, { IStore } from '../models/Store.js';
import StoreCategory from '../models/StoreCategory.js';
import StoreBrand from '../models/StoreBrand.js';
import StoreFilterDef from '../models/StoreFilterDef.js';
import StoreBanner from '../models/StoreBanner.js';
import StoreProduct from '../models/StoreProduct.js';
import StoreEvent from '../models/StoreEvent.js';
import { getFeatures, getLifecycle } from './store-core.service.js';
import { loadMediaMap, MediaView } from './store-view.service.js';

const isId = (v: unknown): v is string => typeof v === 'string' && mongoose.isValidObjectId(v);

const findPublic = async (slug: string): Promise<IStore | null> => {
    return Store.findOne({ slug: String(slug || '').toLowerCase() });
};

const productView = (p: any, media: Map<string, MediaView>) => ({
    id: String(p._id),
    name: p.name,
    description: p.description,
    price: p.price,
    offer_price: p.offer_price ?? null,
    in_stock: p.in_stock,
    option_names: p.option_names || [],
    variants: (p.variants || []).map((v: any) => ({ key: v.key, options: v.options, price: v.price, offer_price: v.offer_price, in_stock: v.in_stock })),
    /** Lowest price a customer can pay (any variant). Same as the price for simple products. */
    price_from: p.min_price ?? p.offer_price ?? p.price,
    /** Highest price across variants, so a card can show a range like 10 - 40. Same as price_from for simple products. */
    price_to: (() => {
        const base = p.offer_price ?? p.price;
        const vs = p.variants || [];
        if (!vs.length) return base;
        return Math.max(...vs.map((v: any) => (v.price !== null && v.price !== undefined ? v.offer_price ?? v.price : base)));
    })(),
    category_id: p.category_id ? String(p.category_id) : null,
    brand_id: p.brand_id ? String(p.brand_id) : null,
    images: (p.image_ids || []).map((i: any) => media.get(String(i))).filter(Boolean),
    attributes: p.attributes || {},
    /** Added in the last 14 days. */
    is_new: p.created_at ? Date.now() - new Date(p.created_at).getTime() < 14 * 24 * 60 * 60 * 1000 : false,
    /** Customers have asked about it a lot. */
    popular: (p.enquiry_count || 0) >= 5,
});

export const storePublicService = {
    /** Everything the catalog page needs on first load. */
    async getCatalog(slug: string) {
        const store = await findPublic(slug);
        if (!store) return null;
        const life = getLifecycle(store);

        // Draft and suspended stores are not shown at all. Expired stores show a contact page.
        if (life.state === 'draft' || life.state === 'suspended') return null;
        if (!life.public_visible) {
            return {
                available: false,
                store: { name: store.name, slug: store.slug, phone: store.phone, whatsapp: store.whatsapp, currency: store.currency },
            };
        }

        const features = getFeatures(store);
        const now = new Date();
        const [categories, brands, filters, banners, priceAgg, facetAgg] = await Promise.all([
            StoreCategory.find({ store_id: store._id, is_active: true }).sort({ sort_order: 1, created_at: 1 }).lean(),
            StoreBrand.find({ store_id: store._id, is_active: true }).sort({ name: 1 }).lean(),
            features.custom_filters && features.store_filters ? StoreFilterDef.find({ store_id: store._id, is_active: true }).sort({ sort_order: 1, created_at: 1 }).lean() : [],
            features.banners
                ? StoreBanner.find({
                      store_id: store._id,
                      is_active: true,
                      $and: [
                          { $or: [{ starts_at: null }, { starts_at: { $lte: now } }] },
                          { $or: [{ ends_at: null }, { ends_at: { $gte: now } }] },
                      ],
                  })
                      .sort({ sort_order: 1, created_at: 1 })
                      .lean()
                : [],
            StoreProduct.aggregate([
                { $match: { store_id: store._id, is_active: true } },
                { $group: { _id: null, min: { $min: { $ifNull: ['$min_price', { $ifNull: ['$offer_price', '$price'] }] } }, max: { $max: { $ifNull: ['$min_price', { $ifNull: ['$offer_price', '$price'] }] } }, count: { $sum: 1 } } },
            ]),
            StoreProduct.aggregate([
                { $match: { store_id: store._id, is_active: true } },
                {
                    $facet: {
                        category: [{ $group: { _id: '$category_id', n: { $sum: 1 } } }],
                        brand: [{ $group: { _id: '$brand_id', n: { $sum: 1 } } }],
                        stock: [{ $group: { _id: '$in_stock', n: { $sum: 1 } } }],
                    },
                },
            ]),
        ]);
        const facets = facetAgg[0] || { category: [], brand: [], stock: [] };
        const countOf = (rows: { _id: unknown; n: number }[], id: unknown) => rows.find((r) => String(r._id) === String(id))?.n || 0;

        const media = await loadMediaMap([store.logo_media_id, ...banners.map((b) => b.image_media_id), ...categories.map((c) => c.image_media_id)]);

        const bannerView = (b: any) => ({
            id: String(b._id),
            image: media.get(String(b.image_media_id)) || null,
            link_type: b.link_type,
            link_target: b.link_target,
        });
        const inWindow = (b: any) => (!b.popup_starts_at || b.popup_starts_at <= now) && (!b.popup_ends_at || b.popup_ends_at >= now);
        const popupSrc = features.popup_banner ? banners.find((b) => b.is_popup && inWindow(b)) : null;
        // Normal carousel excludes the pinned popup so a poster is not shown twice.
        const carousel = banners.filter((b) => !(features.popup_banner && b.is_popup));

        const enquiry = store.settings.enquiry;
        const enquiryOn = features.whatsapp_enquiry && enquiry.enabled && Boolean(enquiry.number);

        return {
            available: true,
            lifecycle: { state: life.state, days_left: life.days_left },
            store: {
                name: store.name,
                slug: store.slug,
                description: store.description,
                logo: store.logo_media_id ? media.get(String(store.logo_media_id)) || null : null,
                phone: store.phone,
                whatsapp: store.whatsapp,
                address: store.address,
                currency: store.currency,
            },
            banners: carousel.map(bannerView),
            popup: popupSrc
                ? { ...bannerView(popupSrc), seconds: popupSrc.popup_seconds, version: `${popupSrc._id}-${new Date(popupSrc.updated_at).getTime()}` }
                : null,
            enquiry: enquiryOn
                ? { number: enquiry.number, template: enquiry.template, show_on_card: enquiry.show_on_card, show_on_detail: enquiry.show_on_detail, floating: enquiry.floating }
                : null,
            categories: categories.map((c) => ({ id: String(c._id), name: c.name, count: countOf(facets.category, c._id), image: c.image_media_id ? media.get(String(c.image_media_id)) || null : null })),
            brands: brands.map((b) => ({ id: String(b._id), name: b.name, count: countOf(facets.brand, b._id) })),
            stock: { in: countOf(facets.stock, true), out: countOf(facets.stock, false) },
            filters: filters.map((f: any) => ({ id: String(f._id), name: f.name, type: f.type || 'options', unit: f.unit || '', options: f.options || [], buckets: f.buckets || [], category_id: f.category_id ? String(f.category_id) : null })),
            /** null = this store shows no filter panel at all. */
            filter_panel: (() => {
                if (!features.store_filters) return null;
                const d = store.settings?.filters;
                const panel = {
                    category: d?.category ?? true,
                    brand: d?.brand ?? true,
                    price: d?.price ?? true,
                    availability: d?.availability ?? true,
                    custom: filters.length > 0,
                };
                return Object.values(panel).some(Boolean) ? panel : null;
            })(),
            price_range: priceAgg[0] ? { min: priceAgg[0].min, max: priceAgg[0].max } : { min: 0, max: 0 },
            product_count: priceAgg[0]?.count || 0,
        };
    },

    async listProducts(slug: string, query: any) {
        const store = await findPublic(slug);
        if (!store || !getLifecycle(store).public_visible) return null;

        const match: Record<string, unknown> = { store_id: store._id, is_active: true };
        const cats = String(query.category || '').split(',').filter(isId);
        if (cats.length) match.category_id = { $in: cats.map((c) => new mongoose.Types.ObjectId(c)) };
        const brands = String(query.brand || '').split(',').filter(isId);
        if (brands.length) match.brand_id = { $in: brands.map((b) => new mongoose.Types.ObjectId(b)) };
        // availability=in,out  (both or neither = everything). The old in_stock=1 still works.
        const avail = String(query.availability || '').split(',');
        if (query.in_stock === '1' || (avail.includes('in') && !avail.includes('out'))) match.in_stock = true;
        else if (avail.includes('out') && !avail.includes('in')) match.in_stock = false;
        const q = String(query.q || '').trim().slice(0, 60);
        if (q) match.name = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

        // attr[<filterId>]=a,b  -> option filters: the product has at least one of the chosen values.
        // For number-range filters the values are buckets like "100-200" or "500-" (open ended).
        const attrs = (query.attr || {}) as Record<string, unknown>;
        const exprAnd: any[] = [];
        if (getFeatures(store).custom_filters && Object.keys(attrs).length) {
            const defs = await StoreFilterDef.find({ store_id: store._id, is_active: true }).select('type').lean();
            const typeOf = new Map(defs.map((d) => [String(d._id), d.type || 'options']));
            for (const [fid, raw] of Object.entries(attrs)) {
                if (!isId(fid) || !typeOf.has(fid)) continue;
                const vals = String(raw).split(',').map((v) => v.trim().slice(0, 40)).filter(Boolean);
                if (!vals.length) continue;
                if (typeOf.get(fid) === 'range') {
                    const num = { $convert: { input: { $arrayElemAt: [`$attributes.${fid}`, 0] }, to: 'double', onError: null, onNull: null } };
                    const ors = vals
                        .map((v) => v.split('-'))
                        .filter((p) => p.length === 2 && Number.isFinite(Number(p[0])) && p[0] !== '')
                        .map(([lo, hi]) => ({
                            $and: [{ $ne: [num, null] }, { $gte: [num, Number(lo)] }, ...(hi !== '' && Number.isFinite(Number(hi)) ? [{ $lt: [num, Number(hi)] }] : [])],
                        }));
                    if (ors.length) exprAnd.push({ $or: ors });
                } else {
                    match[`attributes.${fid}`] = { $in: vals };
                }
            }
        }
        if (exprAnd.length) match.$expr = exprAnd.length === 1 ? exprAnd[0] : { $and: exprAnd };

        const min = Number(query.min);
        const max = Number(query.max);
        const priceMatch: Record<string, number> = {};
        if (Number.isFinite(min) && query.min !== '' && query.min !== undefined) priceMatch.$gte = min;
        if (Number.isFinite(max) && query.max !== '' && query.max !== undefined) priceMatch.$lte = max;

        const sortKey = String(query.sort || 'popular');
        const sort: Record<string, 1 | -1> =
            sortKey === 'price_asc'
                ? { eff_price: 1, _id: 1 }
                : sortKey === 'price_desc'
                  ? { eff_price: -1, _id: 1 }
                  : sortKey === 'newest'
                    ? { created_at: -1, _id: 1 }
                    : { enquiry_count: -1, created_at: -1, _id: 1 }; // popular

        const page = Math.max(1, Math.floor(Number(query.page) || 1));
        const limit = Math.min(48, Math.max(1, Math.floor(Number(query.limit) || 24)));

        const pipeline: any[] = [
            { $match: match },
            { $addFields: { eff_price: { $ifNull: ['$min_price', { $ifNull: ['$offer_price', '$price'] }] } } },
            ...(Object.keys(priceMatch).length ? [{ $match: { eff_price: priceMatch } }] : []),
            {
                $facet: {
                    rows: [{ $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }],
                    total: [{ $count: 'n' }],
                },
            },
        ];
        const [result] = await StoreProduct.aggregate(pipeline);
        const rows = result.rows as any[];
        const total = result.total[0]?.n || 0;
        const media = await loadMediaMap(rows.flatMap((r) => r.image_ids || []));
        return { products: rows.map((r) => productView(r, media)), total, page, pages: Math.max(1, Math.ceil(total / limit)) };
    },

    async getProduct(slug: string, productId: string) {
        const store = await findPublic(slug);
        if (!store || !getLifecycle(store).public_visible || !isId(productId)) return null;
        const p = await StoreProduct.findOne({ _id: productId, store_id: store._id, is_active: true }).lean();
        if (!p) return null;
        const media = await loadMediaMap(p.image_ids || []);
        return productView(p, media);
    },

    async recordEvent(slug: string, body: any) {
        const store = await findPublic(slug);
        if (!store || !getLifecycle(store).public_visible) return;
        const type = String(body?.type || '');
        if (!['view', 'enquiry', 'banner_click'].includes(type)) return;
        const doc: Record<string, unknown> = { store_id: store._id, type };
        if (isId(body.product_id)) doc.product_id = body.product_id;
        if (type === 'enquiry' && isId(body.product_id)) {
            await StoreProduct.updateOne({ _id: body.product_id, store_id: store._id }, { $inc: { enquiry_count: 1 } });
        }
        if (isId(body.banner_id)) doc.banner_id = body.banner_id;
        await StoreEvent.create(doc);
    },
};
