import crypto from 'crypto';
import type { ClientSession } from 'mongoose';
import type { IOmsFile } from '../models/OmsMeta.js';
import { draftRepository } from '../repositories/draft.repository.js';
import { fileRepository } from '../repositories/meta.repository.js';
import { storageFor } from '../storage/index.js';
import { can, type Actor } from '../types/index.js';
import { ALLOWED_EXTENSIONS, detectFile } from '../utils/file-type.js';
import { forbidden, notFound, OmsError } from '../utils/oms-error.js';
import { draftScope } from './order-rules.js';
import { purgeAbandonedFiles } from '../jobs/purge-files.job.js';

export const fileView = (f: IOmsFile) => ({ id: String(f._id), name: f.original_name, mime: f.mime, bytes: f.bytes, created_at: f.created_at });

export const fileService = {
    async upload(actor: Actor, purpose: 'order' | 'product', file: { originalname: string; buffer: Buffer } | undefined) {
        const allowed = purpose === 'product' ? can(actor, 'products.manage') : can(actor, 'orders.create') || can(actor, 'orders.edit');
        if (!allowed) throw forbidden();
        if (!file?.buffer?.length) throw new OmsError('Choose a file to upload');
        // Multer reads names as latin1; browsers send UTF-8.
        const name = Buffer.from(file.originalname, 'latin1').toString('utf8').replace(/[\u0000-\u001f"\\/]/g, '_').slice(-200);
        const kind = detectFile(name, file.buffer);
        if (!kind) throw new OmsError(purpose === 'product' ? 'This is not a real JPG, PNG, WebP or GIF image' : `This file type is not supported, or its content does not match its name. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}`);
        if (purpose === 'product' && !kind.image) throw new OmsError('Product photos must be JPG, PNG, WebP or GIF');

        const storage = storageFor();
        const key = `${purpose}/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}${kind.ext}`;
        await storage.save(file.buffer, key, kind.mime);
        const saved = await fileRepository.create({
            provider: storage.name, storage_key: key, original_name: name, mime: kind.mime, bytes: file.buffer.length, purpose, uploaded_by: actor.id as any,
        }).catch(async (err) => {
            await storage.remove(key).catch(() => undefined);
            throw err;
        });
        void purgeAbandonedFiles();
        return fileView(saved.toObject());
    },

    /** `canSeeOrder` is supplied by the caller so that file access always follows order access. */
    async open(actor: Actor, id: string, canSeeOrder: (orderId: string) => Promise<boolean>) {
        const file = await fileRepository.findById(id);
        if (!file) throw notFound('File');
        const allowed = file.order
            ? await canSeeOrder(String(file.order))
            : file.product
              ? can(actor, 'products.view') || can(actor, 'orders.view')
              : String(file.uploaded_by) === actor.id || Boolean(file.draft && (await draftRepository.findOne({ $and: [{ _id: file.draft }, draftScope(actor)] })));
        if (!allowed) throw notFound('File');
        return { file, stream: await storageFor(file.provider).open(file.storage_key) };
    },

    async discard(actor: Actor, id: string) {
        const file = await fileRepository.findById(id);
        // Still part of a saved, unfinished order. It is let go once that is saved without it.
        if (file?.draft && !file.order) return;
        if (!file || String(file.uploaded_by) !== actor.id) throw notFound('File');
        if (file.order || file.product) throw new OmsError('This file is in use');
        await fileRepository.remove(file._id);
        await storageFor(file.provider).remove(file.storage_key).catch((err) => console.error('OMS: stored file not removed:', err?.message));
    },

    /** Files may be linked if they already belong to the owner, or are fresh uploads by the same employee. */
    async check(actor: Actor, ids: string[], owner: { order?: unknown; product?: unknown; draft?: unknown }, session?: ClientSession) {
        if (!ids.length) return;
        const files = await fileRepository.findMany(ids, session);
        const ok = files.filter((f) => {
            if (owner.order && f.order) return String(f.order) === String(owner.order);
            if (owner.product && f.product) return String(f.product) === String(owner.product);
            return !f.order && !f.product && (String(f.uploaded_by) === actor.id || Boolean(owner.draft && String(f.draft) === String(owner.draft))) && f.purpose === ('order' in owner ? 'order' : 'product');
        });
        if (ok.length !== new Set(ids).size) throw new OmsError('One of the attached files is no longer available. Please upload it again.');
    },
};
