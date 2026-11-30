import mongoose from 'mongoose';
import StoreMedia, { StoreMediaPurpose } from '../models/StoreMedia.js';
import StoreProduct from '../models/StoreProduct.js';
import StoreBanner from '../models/StoreBanner.js';
import StoreCategory from '../models/StoreCategory.js';
import Store from '../models/Store.js';
import { assertValidImage, getStorageProvider, storeMediaFolder } from '../utils/store-storage.util.js';
import type { StoreCtx } from './store-content.service.js';
import { assertEditable, audit, markEdited } from './store-core.service.js';
import { toMediaView } from './store-view.service.js';

const PURPOSES: StoreMediaPurpose[] = ['product', 'banner', 'logo', 'category'];
/** Safety net against runaway uploads that are never attached to anything. */
const MAX_MEDIA_PER_STORE = 1500;

export const storeMediaService = {
    async upload(ctx: StoreCtx, buffer: Buffer | undefined, purposeRaw: unknown) {
        const purpose = String(purposeRaw || 'product') as StoreMediaPurpose;
        if (!PURPOSES.includes(purpose)) throw new Error('Unknown image type');
        assertEditable(ctx.store, ctx.actor);
        const valid = assertValidImage(buffer);

        const count = await StoreMedia.countDocuments({ store_id: ctx.store._id });
        if (count >= MAX_MEDIA_PER_STORE) throw new Error('Too many images uploaded. Delete unused ones first.');

        const stored = await getStorageProvider().upload(valid, storeMediaFolder(String(ctx.store._id), purpose));
        const media = await StoreMedia.create({
            store_id: ctx.store._id,
            purpose,
            ...stored,
            uploaded_by: ctx.actor.kind === 'admin' ? `admin:${ctx.actor.id}` : `owner:${ctx.actor.id}`,
        });
        return toMediaView(media);
    },

    /** Delete media rows and their stored files. Failures are logged, never thrown. */
    async remove(storeId: mongoose.Types.ObjectId | string, ids: (mongoose.Types.ObjectId | string)[]) {
        if (!ids.length) return;
        const docs = await StoreMedia.find({ _id: { $in: ids }, store_id: storeId });
        const provider = getStorageProvider();
        for (const d of docs) {
            try {
                await provider.remove(d.public_id);
            } catch (err) {
                console.error('Store image delete failed:', d.public_id, err);
            }
        }
        await StoreMedia.deleteMany({ _id: { $in: docs.map((d) => d._id) } });
    },

    /** Owner or admin deletes an unused upload. Refuses if something still points at it. */
    async removeUnused(ctx: StoreCtx, mediaId: string) {
        assertEditable(ctx.store, ctx.actor);
        if (!mongoose.isValidObjectId(mediaId)) throw new Error('Image not found');
        const id = new mongoose.Types.ObjectId(mediaId);
        const [p, b, c, s] = await Promise.all([
            StoreProduct.exists({ store_id: ctx.store._id, image_ids: id }),
            StoreBanner.exists({ store_id: ctx.store._id, image_media_id: id }),
            StoreCategory.exists({ store_id: ctx.store._id, image_media_id: id }),
            Store.exists({ _id: ctx.store._id, logo_media_id: id }),
        ]);
        if (p || b || c || s) throw new Error('This image is still in use');
        await this.remove(ctx.store._id as mongoose.Types.ObjectId, [id]);
    },

    /** Used when a whole store is purged after the retention period. */
    async removeAllForStore(storeId: mongoose.Types.ObjectId | string) {
        const docs = await StoreMedia.find({ store_id: storeId }).select('_id').lean();
        await this.remove(storeId, docs.map((d) => d._id as mongoose.Types.ObjectId));
    },

    async setLogo(ctx: StoreCtx, mediaId: string | null) {
        assertEditable(ctx.store, ctx.actor);
        const previous = ctx.store.logo_media_id;
        if (mediaId) {
            const exists = await StoreMedia.exists({ _id: mediaId, store_id: ctx.store._id, purpose: 'logo' });
            if (!exists) throw new Error('Upload the logo again, then save');
            ctx.store.logo_media_id = new mongoose.Types.ObjectId(mediaId);
        } else ctx.store.logo_media_id = null;
        await ctx.store.save();
        if (previous && String(previous) !== String(mediaId)) await this.remove(ctx.store._id as mongoose.Types.ObjectId, [previous]);
        await markEdited(ctx.store._id as mongoose.Types.ObjectId, ctx.actor);
        await audit(ctx.store._id as mongoose.Types.ObjectId, ctx.actor, 'logo_changed');
    },
};
