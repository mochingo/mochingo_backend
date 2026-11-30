import StorePlan from '../models/StorePlan.js';
import StoreAddon from '../models/StoreAddon.js';
import Store from '../models/Store.js';
import { EMPTY_FEATURES, EMPTY_LIMITS, STORE_FEATURE_KEYS, STORE_LIMIT_KEYS, StoreFeatureKey, StoreLimitKey } from '../config/store.config.js';
import { sanitizeFeatures, sanitizeLimits } from './store-core.service.js';

const str = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max);

const price = (v: unknown): number => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new Error('Enter a valid price');
    return Math.round(n * 100) / 100;
};

export const storePlanService = {
    // ─── Plans ───────────────────────────────────────────────────────────
    async listPlans(includeInactive = false) {
        return StorePlan.find(includeInactive ? {} : { is_active: true }).sort({ sort_order: 1, price: 1 }).lean();
    },

    async createPlan(body: any) {
        const name = str(body?.name, 80);
        if (!name) throw new Error('Plan name is required');
        return StorePlan.create({
            name,
            description: str(body.description, 400),
            price: price(body.price),
            currency: 'INR',
            duration_days: Math.max(1, Math.floor(Number(body.duration_days) || 365)),
            limits: sanitizeLimits(body.limits, EMPTY_LIMITS),
            features: sanitizeFeatures(body.features, EMPTY_FEATURES),
            is_bundle: Boolean(body.is_bundle),
            is_active: body.is_active !== false,
            sort_order: Math.floor(Number(body.sort_order) || 0),
        });
    },

    async updatePlan(id: string, body: any) {
        const plan = await StorePlan.findById(id);
        if (!plan) throw new Error('Plan not found');
        if (body.name !== undefined) {
            const name = str(body.name, 80);
            if (!name) throw new Error('Plan name is required');
            plan.name = name;
        }
        if (body.description !== undefined) plan.description = str(body.description, 400);
        if (body.price !== undefined) plan.price = price(body.price);
        if (body.duration_days !== undefined) plan.duration_days = Math.max(1, Math.floor(Number(body.duration_days) || 365));
        if (body.limits !== undefined) plan.limits = sanitizeLimits(body.limits, plan.limits);
        if (body.features !== undefined) plan.features = sanitizeFeatures(body.features, plan.features);
        if (body.is_bundle !== undefined) plan.is_bundle = Boolean(body.is_bundle);
        if (body.is_active !== undefined) plan.is_active = Boolean(body.is_active);
        if (body.sort_order !== undefined) plan.sort_order = Math.floor(Number(body.sort_order) || 0);
        plan.markModified('limits');
        plan.markModified('features');
        await plan.save();
        return plan;
    },

    /** Plans already used by a store are only hidden, never deleted. */
    async deletePlan(id: string) {
        const used = await Store.exists({ 'subscription.plan_id': id });
        if (used) {
            await StorePlan.updateOne({ _id: id }, { $set: { is_active: false } });
            return { archived: true };
        }
        await StorePlan.deleteOne({ _id: id });
        return { archived: false };
    },

    // ─── Add-ons ─────────────────────────────────────────────────────────
    async listAddons(includeInactive = false) {
        return StoreAddon.find(includeInactive ? {} : { is_active: true }).sort({ sort_order: 1, price: 1 }).lean();
    },

    async createAddon(body: any) {
        const name = str(body?.name, 80);
        if (!name) throw new Error('Add-on name is required');
        const { limit_increments, enables_features } = this.parseAddonEffects(body);
        if (!Object.keys(limit_increments).length && !enables_features.length) {
            throw new Error('An add-on must raise a limit or switch on a feature');
        }
        return StoreAddon.create({
            name,
            description: str(body.description, 400),
            price: price(body.price),
            currency: 'INR',
            limit_increments,
            enables_features,
            is_active: body.is_active !== false,
            sort_order: Math.floor(Number(body.sort_order) || 0),
        });
    },

    async updateAddon(id: string, body: any) {
        const addon = await StoreAddon.findById(id);
        if (!addon) throw new Error('Add-on not found');
        if (body.name !== undefined) {
            const name = str(body.name, 80);
            if (!name) throw new Error('Add-on name is required');
            addon.name = name;
        }
        if (body.description !== undefined) addon.description = str(body.description, 400);
        if (body.price !== undefined) addon.price = price(body.price);
        if (body.limit_increments !== undefined || body.enables_features !== undefined) {
            const fx = this.parseAddonEffects({
                limit_increments: body.limit_increments ?? addon.limit_increments,
                enables_features: body.enables_features ?? addon.enables_features,
            });
            addon.limit_increments = fx.limit_increments;
            addon.enables_features = fx.enables_features;
            addon.markModified('limit_increments');
        }
        if (body.is_active !== undefined) addon.is_active = Boolean(body.is_active);
        if (body.sort_order !== undefined) addon.sort_order = Math.floor(Number(body.sort_order) || 0);
        await addon.save();
        return addon;
    },

    async deleteAddon(id: string) {
        await StoreAddon.deleteOne({ _id: id });
    },

    parseAddonEffects(body: any) {
        const limit_increments: Partial<Record<StoreLimitKey, number>> = {};
        const src = (body?.limit_increments || {}) as Record<string, unknown>;
        for (const key of STORE_LIMIT_KEYS) {
            if (src[key] === undefined || src[key] === '' || Number(src[key]) === 0) continue;
            const n = Math.floor(Number(src[key]));
            if (!Number.isFinite(n) || n < 0 || n > 100000) throw new Error(`Invalid value for ${key}`);
            limit_increments[key] = n;
        }
        const enables_features = (Array.isArray(body?.enables_features) ? body.enables_features : []).filter(
            (f: unknown): f is StoreFeatureKey => STORE_FEATURE_KEYS.includes(f as StoreFeatureKey)
        );
        return { limit_increments, enables_features: Array.from(new Set(enables_features)) as StoreFeatureKey[] };
    },

    /** First-run defaults so the admin has something to assign. Safe to call repeatedly. */
    async seedDefaults() {
        if ((await StorePlan.countDocuments()) === 0) {
            const base = { currency: 'INR', duration_days: 365, is_active: true };
            await StorePlan.insertMany([
                {
                    ...base, name: 'Starter', description: 'For a small shop getting its first catalog online.', price: 1500, sort_order: 1,
                    limits: { max_products: 25, max_categories: 5, max_brands: 10, max_filters: 0, max_banners: 0, max_images_per_product: 1 },
                    features: { ...EMPTY_FEATURES, offer_price: true },
                },
                {
                    ...base, name: 'Shop', description: 'Enough room for most local shops.', price: 3000, sort_order: 2, is_bundle: true,
                    limits: { max_products: 50, max_categories: 10, max_brands: 20, max_filters: 5, max_banners: 3, max_images_per_product: 3 },
                    features: { ...EMPTY_FEATURES, offer_price: true, banners: true, whatsapp_enquiry: true, store_filters: true, custom_filters: true, multi_images: true },
                },
                {
                    ...base, name: 'Pro', description: 'Large catalogs with every feature.', price: 6000, sort_order: 3, is_bundle: true,
                    limits: { max_products: 200, max_categories: 30, max_brands: 60, max_filters: 15, max_banners: 5, max_images_per_product: 5 },
                    features: { banners: true, popup_banner: true, whatsapp_enquiry: true, store_filters: true, custom_filters: true, offer_price: true, multi_images: true },
                },
            ]);
        }
        if ((await StoreAddon.countDocuments()) === 0) {
            await StoreAddon.insertMany([
                { name: '+10 products', price: 300, limit_increments: { max_products: 10 }, sort_order: 1 },
                { name: '+5 categories', price: 200, limit_increments: { max_categories: 5 }, sort_order: 2 },
                { name: '+2 banners', price: 250, limit_increments: { max_banners: 2 }, enables_features: ['banners'], sort_order: 3 },
                { name: 'Popup banner', price: 400, enables_features: ['popup_banner', 'banners'], limit_increments: { max_banners: 1 }, sort_order: 4 },
            ]);
        }
    },
};
