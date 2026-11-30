import mongoose from 'mongoose';
import { IStore } from '../models/Store.js';
import StoreMedia, { IStoreMedia } from '../models/StoreMedia.js';
import { env } from '../config/env.js';
import { getFeatures, getLifecycle, getLimits, countUsage } from './store-core.service.js';
import { mediaUrl } from '../utils/store-storage.util.js';

export const publicStoreUrl = (slug: string): string => `${env.frontendUrl}/s/${slug}`;

export interface MediaView {
    id: string;
    thumb: string;
    medium: string;
    full: string;
}

export const toMediaView = (m: Pick<IStoreMedia, '_id' | 'provider' | 'url'> | null | undefined): MediaView | null =>
    m
        ? {
              id: String(m._id),
              thumb: mediaUrl(m, 'thumb'),
              medium: mediaUrl(m, 'medium'),
              full: mediaUrl(m, 'full'),
          }
        : null;

/** Loads many media docs at once and returns a lookup by id. */
export const loadMediaMap = async (ids: (mongoose.Types.ObjectId | string | null | undefined)[]): Promise<Map<string, MediaView>> => {
    const unique = Array.from(new Set(ids.filter(Boolean).map(String)));
    const map = new Map<string, MediaView>();
    if (!unique.length) return map;
    const docs = await StoreMedia.find({ _id: { $in: unique } }).lean();
    for (const d of docs) {
        const view = toMediaView(d as any);
        if (view) map.set(String(d._id), view);
    }
    return map;
};

/** The shape returned to the owner and to admin. */
export const serializeStore = async (store: IStore, opts: { withUsage?: boolean; viewer: 'owner' | 'admin' }) => {
    const logoMap = await loadMediaMap([store.logo_media_id]);
    const lifecycle = getLifecycle(store);
    const base: Record<string, unknown> = {
        id: String(store._id),
        name: store.name,
        slug: store.slug,
        description: store.description,
        logo: store.logo_media_id ? logoMap.get(String(store.logo_media_id)) || null : null,
        phone: store.phone,
        whatsapp: store.whatsapp,
        address: store.address,
        currency: store.currency,
        status: store.status,
        lifecycle,
        public_url: publicStoreUrl(store.slug),
        limits: getLimits(store),
        features: getFeatures(store),
        plan_id: store.subscription?.plan_id ? String(store.subscription.plan_id) : null,
        plan_name: store.subscription?.plan_name || '',
        starts_at: store.subscription?.starts_at || null,
        expires_at: store.subscription?.expires_at || null,
        addons: (store.subscription?.addons || []).map((a) => ({ name: a.name, added_at: a.added_at })),
        settings: store.settings,
        qr_id: store.qr_id ? String(store.qr_id) : null,
        // The owner only sees that support edited; admin gets the same plus the audit trail elsewhere.
        last_edited_by: store.last_edited_by || null,
        created_at: store.created_at,
        updated_at: store.updated_at,
    };
    if (opts.withUsage) base.usage = await countUsage(store._id as mongoose.Types.ObjectId);
    if (opts.viewer === 'admin') {
        base.owner_id = store.owner_id ? String(store.owner_id) : null;
        base.invited_email = store.invited_email || null;
        base.subscription = {
            source: store.subscription?.source,
            payment_ref: store.subscription?.payment_ref,
            amount: store.subscription?.amount,
            currency: store.subscription?.currency,
            history: [...(store.subscription?.history || [])].reverse().slice(0, 30),
        };
    }
    return base;
};
