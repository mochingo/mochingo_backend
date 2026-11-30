import mongoose from 'mongoose';
import Store, { IStore } from '../models/Store.js';
import StorePlan from '../models/StorePlan.js';
import StoreAddon from '../models/StoreAddon.js';
import StoreAuditLog from '../models/StoreAuditLog.js';
import StorePurchase from '../models/StorePurchase.js';
import StoreRequest from '../models/StoreRequest.js';
import User from '../models/User.js';
import DynamicQR from '../models/DynamicQR.js';
import { DAY_MS, STORE_LIMIT_KEYS, EMPTY_FEATURES, EMPTY_LIMITS } from '../config/store.config.js';
import {
    StoreActor,
    audit,
    getLifecycle,
    logSubscription,
    sanitizeFeatures,
    sanitizeLimits,
    uniqueSlug,
    countUsage,
} from './store-core.service.js';
import { serializeStore, publicStoreUrl } from './store-view.service.js';

const str = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max);
const emailOrNull = (v: unknown): string | null => {
    const e = String(v ?? '').trim().toLowerCase();
    if (!e) return null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Enter a valid email address');
    return e;
};
const digits = (v: unknown): string => String(v ?? '').replace(/[^\d+]/g, '').slice(0, 20);
const currencyCode = (v: unknown): string => {
    const c = String(v ?? 'INR').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) throw new Error('Currency must be a 3-letter code such as INR or USD');
    return c;
};

const getStore = async (id: string): Promise<IStore> => {
    if (!mongoose.isValidObjectId(id)) throw new Error('Store not found');
    const store = await Store.findById(id);
    if (!store) throw new Error('Store not found');
    return store;
};

/** Copies a plan into the store and sets the dates. Used by create, approve and change-plan. */
export const applyPlanToStore = async (
    store: IStore,
    planId: string,
    opts: { addonIds?: string[]; expiresAt?: Date | null; source?: 'manual' | 'whatsapp' | 'gateway'; paymentRef?: string; amount?: number; by: string }
): Promise<void> => {
    const plan = await StorePlan.findById(planId);
    if (!plan) throw new Error('Plan not found');

    const limits = { ...EMPTY_LIMITS, ...(plan.limits as object) } as typeof EMPTY_LIMITS;
    const planFeatures = plan.features as Partial<typeof EMPTY_FEATURES>;
    // Plans created before 'store_filters' existed already gave stores their filters, so keep that.
    const features = { ...EMPTY_FEATURES, store_filters: planFeatures.store_filters === undefined, ...planFeatures } as typeof EMPTY_FEATURES;
    const addons: IStore['subscription']['addons'] = [];

    for (const addonId of opts.addonIds || []) {
        const addon = await StoreAddon.findById(addonId);
        if (!addon) continue;
        for (const key of STORE_LIMIT_KEYS) limits[key] += Number(addon.limit_increments?.[key] || 0);
        for (const f of addon.enables_features || []) features[f] = true;
        addons.push({ addon_id: addon._id as mongoose.Types.ObjectId, name: addon.name, added_at: new Date() });
    }

    const now = new Date();
    store.subscription.plan_id = plan._id as mongoose.Types.ObjectId;
    store.subscription.plan_name = plan.name;
    store.subscription.limits = limits;
    store.subscription.features = features;
    store.subscription.addons = addons;
    store.subscription.starts_at = now;
    store.subscription.expires_at = opts.expiresAt ?? new Date(now.getTime() + plan.duration_days * DAY_MS);
    store.subscription.source = opts.source || 'manual';
    store.subscription.payment_ref = opts.paymentRef || '';
    store.subscription.amount = opts.amount ?? plan.price;
    store.subscription.currency = plan.currency;
    store.markModified('subscription');
    if (store.status === 'draft') store.status = 'active';
    logSubscription(store, 'plan_assigned', `${plan.name}${addons.length ? ` + ${addons.map((a) => a.name).join(', ')}` : ''}`, opts.by);

    // Purchase ledger: the first plan is 'initial', the same plan again is a renewal, a different one a change.
    const earlier = await StorePurchase.findOne({ store_id: store._id, kind: { $ne: 'addon' } }).sort({ created_at: -1 }).lean();
    const kind = !earlier ? 'initial' : String(earlier.plan_id) === String(plan._id) ? 'renewal' : 'plan_change';
    await StorePurchase.create({
        store_id: store._id,
        kind,
        title: plan.name,
        plan_id: plan._id,
        addon_names: addons.map((a) => a.name),
        amount: store.subscription.amount,
        currency: plan.currency,
        payment_ref: opts.paymentRef || '',
        source: opts.source || 'manual',
        limits,
        features: (Object.keys(features) as (keyof typeof features)[]).filter((k) => features[k]),
        expires_at: store.subscription.expires_at,
        by: opts.by,
    });
};

export const storeAdminService = {
    async create(body: any, admin: StoreActor): Promise<any> {
        const name = str(body?.name, 100);
        if (!name) throw new Error('Store name is required');
        const slug = await uniqueSlug(str(body.slug, 50) || name);

        const store = new Store({
            name,
            slug,
            description: str(body.description, 600),
            phone: digits(body.phone),
            whatsapp: digits(body.whatsapp),
            address: str(body.address, 300),
            currency: currencyCode(body.currency),
            invited_email: emailOrNull(body.owner_email),
            status: 'draft',
            created_by: admin.id,
        });
        store.settings.enquiry.number = store.whatsapp;

        if (body.plan_id) {
            const expiresAt = body.expires_at ? new Date(body.expires_at) : null;
            if (expiresAt && Number.isNaN(expiresAt.getTime())) throw new Error('Expiry date is not valid');
            await applyPlanToStore(store, String(body.plan_id), {
                addonIds: Array.isArray(body.addon_ids) ? body.addon_ids.map(String) : [],
                expiresAt,
                source: 'manual',
                paymentRef: str(body.payment_ref, 80),
                amount: body.amount !== undefined && body.amount !== '' ? Number(body.amount) : undefined,
                by: admin.name,
            });
        }
        if (body.owner_user_id) await this.assignOwnerUser(store, String(body.owner_user_id));

        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, 'store_created', { name, plan: store.subscription.plan_name });
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    async list(query: any) {
        const page = Math.max(1, Math.floor(Number(query.page) || 1));
        const limit = Math.min(50, Math.max(1, Math.floor(Number(query.limit) || 20)));
        const filter: Record<string, unknown> = {};
        const search = str(query.search, 80);
        if (search) {
            const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            filter.$or = [{ name: rx }, { slug: rx }, { invited_email: rx }];
        }
        const now = new Date();
        const soon = new Date(now.getTime() + 14 * DAY_MS);
        const f = str(query.filter, 20);
        if (f === 'draft') filter.status = 'draft';
        else if (f === 'suspended') filter.status = 'suspended';
        else if (f === 'active') Object.assign(filter, { status: 'active', 'subscription.expires_at': { $gt: now } });
        else if (f === 'expiring') Object.assign(filter, { status: 'active', 'subscription.expires_at': { $gt: now, $lte: soon } });
        else if (f === 'expired') Object.assign(filter, { status: 'active', 'subscription.expires_at': { $lte: now } });
        else if (f === 'no_owner') Object.assign(filter, { owner_id: null });

        const [rows, total] = await Promise.all([
            Store.find(filter).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit),
            Store.countDocuments(filter),
        ]);
        const ownerIds = rows.map((s) => s.owner_id).filter(Boolean);
        const owners = ownerIds.length ? await User.find({ _id: { $in: ownerIds } }).select('name email').lean() : [];
        const ownerMap = new Map(owners.map((o) => [String(o._id), o]));

        const stores = await Promise.all(
            rows.map(async (s) => {
                const view: any = await serializeStore(s, { viewer: 'admin', withUsage: true });
                const o = s.owner_id ? ownerMap.get(String(s.owner_id)) : null;
                view.owner = o ? { id: String(o._id), name: o.name, email: o.email } : null;
                return view;
            })
        );
        return { stores, total, page, pages: Math.max(1, Math.ceil(total / limit)) };
    },

    async stats() {
        const now = new Date();
        const soon = new Date(now.getTime() + 14 * DAY_MS);
        const [all, active, expiring, expired, draft, pendingRequests] = await Promise.all([
            Store.countDocuments(),
            Store.countDocuments({ status: 'active', 'subscription.expires_at': { $gt: now } }),
            Store.countDocuments({ status: 'active', 'subscription.expires_at': { $gt: now, $lte: soon } }),
            Store.countDocuments({ status: 'active', 'subscription.expires_at': { $lte: now } }),
            Store.countDocuments({ status: 'draft' }),
            StoreRequest.countDocuments({ status: 'pending' }),
        ]);
        return { all, active, expiring, expired, draft, pending_requests: pendingRequests };
    },

    async detail(id: string) {
        const store = await getStore(id);
        const view: any = await serializeStore(store, { viewer: 'admin', withUsage: true });
        if (store.owner_id) {
            const o = await User.findById(store.owner_id).select('name email mobile_number').lean();
            view.owner = o ? { id: String(o._id), name: o.name, email: o.email, phone: o.mobile_number || '' } : null;
        } else view.owner = null;
        view.purchases = (await StorePurchase.find({ store_id: store._id }).sort({ created_at: -1 }).limit(50).lean()).map((p) => ({
            id: String(p._id),
            kind: p.kind,
            title: p.title,
            addon_names: p.addon_names,
            amount: p.amount,
            currency: p.currency,
            payment_ref: p.payment_ref,
            limits: p.limits,
            features: p.features,
            expires_at: p.expires_at,
            by: p.by,
            at: p.created_at,
        }));
        view.audit = (await StoreAuditLog.find({ store_id: store._id }).sort({ created_at: -1 }).limit(40).lean()).map((a) => ({
            id: String(a._id),
            actor_kind: a.actor_kind,
            actor_name: a.actor_name,
            action: a.action,
            detail: a.detail,
            at: a.created_at,
        }));
        return view;
    },

    async updateProfile(id: string, body: any, admin: StoreActor) {
        const store = await getStore(id);
        if (body.name !== undefined) {
            const name = str(body.name, 100);
            if (!name) throw new Error('Store name is required');
            store.name = name;
        }
        if (body.slug !== undefined && str(body.slug, 50) && str(body.slug, 50) !== store.slug) {
            store.slug = await uniqueSlug(str(body.slug, 50), String(store._id));
        }
        if (body.description !== undefined) store.description = str(body.description, 600);
        if (body.phone !== undefined) store.phone = digits(body.phone);
        if (body.whatsapp !== undefined) store.whatsapp = digits(body.whatsapp);
        if (body.address !== undefined) store.address = str(body.address, 300);
        if (body.currency !== undefined) store.currency = currencyCode(body.currency);
        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, 'profile_updated', { fields: Object.keys(body) });
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    /** Change plan: replaces limits/features with the plan's snapshot and resets dates. */
    async changePlan(id: string, body: any, admin: StoreActor) {
        const store = await getStore(id);
        if (!body?.plan_id) throw new Error('Choose a plan');
        const expiresAt = body.expires_at ? new Date(body.expires_at) : null;
        if (expiresAt && Number.isNaN(expiresAt.getTime())) throw new Error('Expiry date is not valid');
        await applyPlanToStore(store, String(body.plan_id), {
            addonIds: Array.isArray(body.addon_ids) ? body.addon_ids.map(String) : [],
            expiresAt,
            source: 'manual',
            paymentRef: str(body.payment_ref, 80),
            amount: body.amount !== undefined && body.amount !== '' ? Number(body.amount) : undefined,
            by: admin.name,
        });
        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, 'plan_changed', { plan: store.subscription.plan_name });
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    async addAddon(id: string, body: any, admin: StoreActor) {
        const store = await getStore(id);
        const addon = await StoreAddon.findById(body?.addon_id);
        if (!addon) throw new Error('Add-on not found');
        const limits = sanitizeLimits(store.subscription.limits);
        for (const key of STORE_LIMIT_KEYS) limits[key] += Number(addon.limit_increments?.[key] || 0);
        const features = sanitizeFeatures(store.subscription.features);
        for (const f of addon.enables_features || []) features[f] = true;
        store.subscription.limits = limits;
        store.subscription.features = features;
        store.subscription.addons.push({ addon_id: addon._id as mongoose.Types.ObjectId, name: addon.name, added_at: new Date() });
        store.markModified('subscription');
        logSubscription(store, 'addon_added', addon.name, admin.name);
        await store.save();
        await StorePurchase.create({
            store_id: store._id,
            kind: 'addon',
            title: addon.name,
            addon_names: [addon.name],
            amount: body?.amount !== undefined && body.amount !== '' ? Number(body.amount) || 0 : addon.price,
            currency: addon.currency,
            payment_ref: str(body?.payment_ref, 80),
            source: 'manual',
            limits: addon.limit_increments || {},
            features: addon.enables_features || [],
            by: admin.name,
        });
        await audit(store._id as mongoose.Types.ObjectId, admin, 'addon_added', { addon: addon.name });
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    /** Per-store override of any limit or feature. */
    async setLimitsAndFeatures(id: string, body: any, admin: StoreActor) {
        const store = await getStore(id);
        const before = { limits: store.subscription.limits, features: store.subscription.features };
        if (body.limits !== undefined) store.subscription.limits = sanitizeLimits(body.limits, sanitizeLimits(store.subscription.limits));
        if (body.features !== undefined) store.subscription.features = sanitizeFeatures(body.features, sanitizeFeatures(store.subscription.features));
        store.markModified('subscription');
        logSubscription(store, 'limits_overridden', 'Limits or features edited by admin', admin.name);
        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, 'limits_overridden', { before, after: { limits: store.subscription.limits, features: store.subscription.features } });
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    /** Extend by days, or set an exact date. */
    async setExpiry(id: string, body: any, admin: StoreActor) {
        const store = await getStore(id);
        let next: Date;
        if (body?.expires_at) {
            next = new Date(body.expires_at);
            if (Number.isNaN(next.getTime())) throw new Error('Expiry date is not valid');
        } else {
            const days = Math.floor(Number(body?.extend_days));
            if (!Number.isFinite(days) || days < 1 || days > 3650) throw new Error('Enter a number of days between 1 and 3650');
            const from = store.subscription.expires_at && new Date(store.subscription.expires_at) > new Date() ? new Date(store.subscription.expires_at) : new Date();
            next = new Date(from.getTime() + days * DAY_MS);
        }
        const previous = store.subscription.expires_at;
        store.subscription.expires_at = next;
        if (!store.subscription.starts_at) store.subscription.starts_at = new Date();
        store.markModified('subscription');
        if (store.status === 'draft') store.status = 'active';
        logSubscription(store, 'expiry_changed', `${previous ? new Date(previous).toISOString().slice(0, 10) : 'none'} → ${next.toISOString().slice(0, 10)}`, admin.name);
        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, 'expiry_changed', { from: previous, to: next });
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    async setStatus(id: string, status: 'active' | 'suspended', admin: StoreActor) {
        if (status !== 'active' && status !== 'suspended') throw new Error('Status must be active or suspended');
        const store = await getStore(id);
        if (status === 'active' && !store.subscription.expires_at) throw new Error('Assign a plan before activating this store');
        store.status = status;
        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, status === 'suspended' ? 'suspended' : 'reactivated');
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    async assignOwnerUser(store: IStore, userId: string) {
        const user = await User.findById(userId);
        if (!user) throw new Error('User not found');
        store.owner_id = user._id as mongoose.Types.ObjectId;
        store.invited_email = user.email;
    },

    /** Move ownership. Either an existing user id, or an email invited to sign in with Google. */
    async transferOwner(id: string, body: any, admin: StoreActor) {
        const store = await getStore(id);
        const previous = { owner_id: store.owner_id ? String(store.owner_id) : null, invited_email: store.invited_email };
        if (body?.user_id) {
            await this.assignOwnerUser(store, String(body.user_id));
        } else {
            const email = emailOrNull(body?.email);
            if (!email) throw new Error('Enter the new owner’s Gmail address');
            const existing = await User.findOne({ email });
            if (existing) {
                store.owner_id = existing._id as mongoose.Types.ObjectId;
            } else {
                store.owner_id = null; // linked automatically on their first Google sign-in
            }
            store.invited_email = email;
        }
        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, 'owner_transferred', { from: previous, to: { owner_id: store.owner_id ? String(store.owner_id) : null, invited_email: store.invited_email } });
        return this.detail(id);
    },

    /** Point an existing dynamic QR at this store. */
    async linkQr(id: string, body: any, admin: StoreActor) {
        const store = await getStore(id);
        const token = str(body?.token, 60).toLowerCase();
        if (!token) {
            store.qr_id = null;
            await store.save();
            await audit(store._id as mongoose.Types.ObjectId, admin, 'qr_unlinked');
            return serializeStore(store, { viewer: 'admin', withUsage: true });
        }
        const qr = await DynamicQR.findOne({ token });
        if (!qr) throw new Error('No QR code found with that token');
        const other = await Store.findOne({ qr_id: qr._id, _id: { $ne: store._id } }).select('name').lean();
        if (other) throw new Error(`That QR is already linked to "${other.name}"`);
        qr.qr_type = 'single';
        qr.manual_redirect_url = publicStoreUrl(store.slug);
        qr.status = 'assigned';
        qr.assigned_by = admin.id as any;
        qr.assigned_at = new Date();
        if (store.owner_id) qr.owner_id = store.owner_id;
        await qr.save();
        store.qr_id = qr._id as mongoose.Types.ObjectId;
        await store.save();
        await audit(store._id as mongoose.Types.ObjectId, admin, 'qr_linked', { token });
        return serializeStore(store, { viewer: 'admin', withUsage: true });
    },

    async usage(id: string) {
        const store = await getStore(id);
        return { usage: await countUsage(store._id as mongoose.Types.ObjectId), lifecycle: getLifecycle(store) };
    },
};
