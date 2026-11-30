import mongoose from 'mongoose';
import Store, { IStore } from '../models/Store.js';
import StoreAuditLog from '../models/StoreAuditLog.js';
import StoreCategory from '../models/StoreCategory.js';
import StoreBrand from '../models/StoreBrand.js';
import StoreProduct from '../models/StoreProduct.js';
import StoreFilterDef from '../models/StoreFilterDef.js';
import StoreBanner from '../models/StoreBanner.js';
import {
    DAY_MS,
    EMPTY_FEATURES,
    EMPTY_LIMITS,
    GRACE_DAYS,
    RETENTION_DAYS,
    STORE_FEATURE_KEYS,
    STORE_FEATURE_LABELS,
    STORE_LIMIT_KEYS,
    StoreFeatureKey,
    StoreFeatures,
    StoreLimitKey,
    StoreLimits,
} from '../config/store.config.js';

export interface StoreActor {
    kind: 'owner' | 'admin';
    id: string;
    name: string;
}

export type StoreState = 'draft' | 'active' | 'grace' | 'offline' | 'purge_due' | 'suspended';

export interface StoreLifecycle {
    state: StoreState;
    days_left: number | null;
    grace_ends_at: Date | null;
    purge_at: Date | null;
    /** Customers can see the catalog. */
    public_visible: boolean;
    /** The owner can add or change things. */
    owner_editable: boolean;
}

export const getLifecycle = (store: Pick<IStore, 'status' | 'subscription'>, now = new Date()): StoreLifecycle => {
    const expires = store.subscription?.expires_at ? new Date(store.subscription.expires_at) : null;
    const none = { days_left: null, grace_ends_at: null, purge_at: null };

    if (store.status === 'suspended') {
        return { state: 'suspended', ...none, public_visible: false, owner_editable: false };
    }
    if (store.status === 'draft' || !expires) {
        return { state: 'draft', ...none, public_visible: false, owner_editable: false };
    }

    const graceEnds = new Date(expires.getTime() + GRACE_DAYS * DAY_MS);
    const purgeAt = new Date(expires.getTime() + RETENTION_DAYS * DAY_MS);
    const daysLeft = Math.ceil((expires.getTime() - now.getTime()) / DAY_MS);

    if (now <= expires) {
        return { state: 'active', days_left: daysLeft, grace_ends_at: graceEnds, purge_at: purgeAt, public_visible: true, owner_editable: true };
    }
    if (now <= graceEnds) {
        return { state: 'grace', days_left: daysLeft, grace_ends_at: graceEnds, purge_at: purgeAt, public_visible: true, owner_editable: false };
    }
    if (now <= purgeAt) {
        return { state: 'offline', days_left: daysLeft, grace_ends_at: graceEnds, purge_at: purgeAt, public_visible: false, owner_editable: false };
    }
    return { state: 'purge_due', days_left: daysLeft, grace_ends_at: graceEnds, purge_at: purgeAt, public_visible: false, owner_editable: false };
};

// ─── Limits and features ─────────────────────────────────────────────────────

export const getLimits = (store: IStore): StoreLimits => ({ ...EMPTY_LIMITS, ...(store.subscription?.limits || {}) });
export const getFeatures = (store: IStore): StoreFeatures => {
    const saved = (store.subscription?.features || {}) as Partial<StoreFeatures>;
    // Stores bought before 'store_filters' existed already had filters, so a missing key counts as on.
    return { ...EMPTY_FEATURES, store_filters: saved.store_filters === undefined, ...saved };
};

export type ContentKind = 'products' | 'categories' | 'brands' | 'filters' | 'banners';

export const KIND_LIMIT: Record<ContentKind, StoreLimitKey> = {
    products: 'max_products',
    categories: 'max_categories',
    brands: 'max_brands',
    filters: 'max_filters',
    banners: 'max_banners',
};

export const KIND_FEATURE: Partial<Record<ContentKind, StoreFeatureKey>> = {
    filters: 'custom_filters',
    banners: 'banners',
};

const KIND_MODEL = {
    products: StoreProduct,
    categories: StoreCategory,
    brands: StoreBrand,
    filters: StoreFilterDef,
    banners: StoreBanner,
} as const;

export const getModel = (kind: ContentKind): mongoose.Model<any> => KIND_MODEL[kind] as unknown as mongoose.Model<any>;

export const countUsage = async (storeId: mongoose.Types.ObjectId | string): Promise<Record<StoreLimitKey, number>> => {
    const id = new mongoose.Types.ObjectId(String(storeId));
    const [products, categories, brands, filters, banners] = await Promise.all([
        StoreProduct.countDocuments({ store_id: id }),
        StoreCategory.countDocuments({ store_id: id }),
        StoreBrand.countDocuments({ store_id: id }),
        StoreFilterDef.countDocuments({ store_id: id }),
        StoreBanner.countDocuments({ store_id: id }),
    ]);
    return {
        max_products: products,
        max_categories: categories,
        max_brands: brands,
        max_filters: filters,
        max_banners: banners,
        max_images_per_product: 0,
    };
};

export const assertFeature = (store: IStore, feature: StoreFeatureKey, override = false): void => {
    if (override) return;
    if (!getFeatures(store)[feature]) {
        throw new Error(`${STORE_FEATURE_LABELS[feature]} is not included in this store's plan. Ask Mochingo to add it.`);
    }
};

export const assertEditable = (store: IStore, actor: StoreActor): void => {
    if (actor.kind === 'admin') return; // admin can always edit
    const life = getLifecycle(store);
    if (life.state === 'suspended') throw new Error('This store is suspended. Contact Mochingo.');
    if (life.state === 'draft') throw new Error('This store is not active yet.');
    if (!life.owner_editable) throw new Error('Your plan has expired. Renew to edit your store.');
};

export const assertCanCreate = async (store: IStore, kind: ContentKind, actor: StoreActor, overrideLimits: boolean): Promise<void> => {
    const feature = KIND_FEATURE[kind];
    if (feature) assertFeature(store, feature, actor.kind === 'admin' && overrideLimits);
    if (actor.kind === 'admin' && overrideLimits) return;
    const key = KIND_LIMIT[kind];
    const limit = getLimits(store)[key];
    const used = (await getModel(kind).countDocuments({ store_id: store._id })) as number;
    if (used >= limit) {
        throw new Error(`You have reached the limit of ${limit} ${kind}. Request more from Mochingo.`);
    }
};

// ─── Audit and editor tracking ───────────────────────────────────────────────

export const audit = async (
    storeId: mongoose.Types.ObjectId | string,
    actor: StoreActor | { kind: 'system'; id: string; name: string },
    action: string,
    detail: Record<string, unknown> = {}
): Promise<void> => {
    try {
        await StoreAuditLog.create({
            store_id: storeId,
            actor_kind: actor.kind,
            actor_id: actor.id,
            actor_name: actor.name,
            action,
            detail,
        });
    } catch (err) {
        console.error('Store audit log failed:', err);
    }
};

export const markEdited = async (storeId: mongoose.Types.ObjectId | string, actor: StoreActor): Promise<void> => {
    await Store.updateOne(
        { _id: storeId },
        { $set: { last_edited_by: { kind: actor.kind, name: actor.kind === 'admin' ? 'Mochingo support' : actor.name, at: new Date() } } }
    );
};

// ─── Slugs ───────────────────────────────────────────────────────────────────

export const slugify = (value: string): string =>
    value
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^\w\s-]/g, '')
        .trim()
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-')
        .slice(0, 50) || 'store';

const RESERVED_SLUGS = new Set(['admin', 'api', 'manage', 'new', 'plans', 'portal-x', 'staff']);

export const uniqueSlug = async (base: string, excludeId?: string): Promise<string> => {
    let slug = slugify(base);
    if (RESERVED_SLUGS.has(slug)) slug = `${slug}-store`;
    let candidate = slug;
    let n = 1;
    // eslint-disable-next-line no-constant-condition
    while (true) {
        const clash = await Store.findOne({ slug: candidate, ...(excludeId ? { _id: { $ne: excludeId } } : {}) }).select('_id').lean();
        if (!clash) return candidate;
        n += 1;
        candidate = `${slug}-${n}`;
    }
};

// ─── Subscription helpers ────────────────────────────────────────────────────

export const sanitizeLimits = (input: unknown, base: StoreLimits = EMPTY_LIMITS): StoreLimits => {
    const out = { ...base };
    const src = (input || {}) as Record<string, unknown>;
    for (const key of STORE_LIMIT_KEYS) {
        if (src[key] === undefined) continue;
        const n = Math.floor(Number(src[key]));
        if (!Number.isFinite(n) || n < 0 || n > 100000) throw new Error(`Invalid value for ${key}`);
        out[key] = n;
    }
    if (out.max_images_per_product < 1) out.max_images_per_product = 1;
    return out;
};

export const sanitizeFeatures = (input: unknown, base: StoreFeatures = EMPTY_FEATURES): StoreFeatures => {
    const out = { ...base };
    const src = (input || {}) as Record<string, unknown>;
    for (const key of STORE_FEATURE_KEYS) {
        if (src[key] !== undefined) out[key] = Boolean(src[key]);
    }
    return out;
};

export const logSubscription = (store: IStore, action: string, note: string, by: string): void => {
    store.subscription.history.push({ at: new Date(), action, note, by });
    if (store.subscription.history.length > 100) store.subscription.history.splice(0, store.subscription.history.length - 100);
};
