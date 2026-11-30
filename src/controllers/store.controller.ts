import { Request, Response } from 'express';
import { sendSuccess, sendError } from '../utils/response.util.js';
import { storePlanService } from '../services/store-plan.service.js';
import { storeAdminService } from '../services/store-admin.service.js';
import { storeRequestService } from '../services/store-request.service.js';
import { storePublicService } from '../services/store-public.service.js';
import { storeContentService, CONTENT_KINDS } from '../services/store-content.service.js';
import { storeMediaService } from '../services/store-media.service.js';
import { storeOwnerService } from '../services/store-owner.service.js';
import { serializeStore } from '../services/store-view.service.js';
import { ContentKind, StoreActor } from '../services/store-core.service.js';
import StoreAuditLog from '../models/StoreAuditLog.js';
import { STORE_FEATURE_LABELS } from '../config/store.config.js';

type Handler = (req: Request, res: Response) => Promise<unknown>;

/** Wraps a handler: errors become `{status:false}` with 404 for "not found" and 400 otherwise. */
const wrap = (fn: Handler) => async (req: Request, res: Response): Promise<void> => {
    try {
        await fn(req, res);
    } catch (error) {
        const message = (error as Error).message || 'Something went wrong';
        sendError(res, message, null, /not found/i.test(message) ? 404 : 400);
    }
};

const adminActor = (req: Request): StoreActor => {
    const a = (req as any).admin as { id: string; email: string };
    return { kind: 'admin', id: a.id, name: a.email };
};

const kindOf = (req: Request): ContentKind => {
    const kind = String(req.params.kind) as ContentKind;
    if (!CONTENT_KINDS.includes(kind)) throw new Error('Not found');
    return kind;
};

// ─── Public ──────────────────────────────────────────────────────────────────
export const publicPlans = wrap(async (_req, res) => {
    const [plans, addons] = await Promise.all([storePlanService.listPlans(), storePlanService.listAddons()]);
    sendSuccess(res, { plans, addons, feature_labels: STORE_FEATURE_LABELS });
});

export const publicCreateRequest = wrap(async (req, res) => {
    sendSuccess(res, await storeRequestService.create((req as any).user.id, req.body), 'Request saved', 201);
});

export const publicCatalog = wrap(async (req, res) => {
    const data = await storePublicService.getCatalog(req.params.slug);
    if (!data) return void sendError(res, 'Store not found', null, 404);
    sendSuccess(res, data);
});

export const publicProducts = wrap(async (req, res) => {
    const data = await storePublicService.listProducts(req.params.slug, req.query);
    if (!data) return void sendError(res, 'Store not found', null, 404);
    sendSuccess(res, data);
});

export const publicProduct = wrap(async (req, res) => {
    const data = await storePublicService.getProduct(req.params.slug, req.params.productId);
    if (!data) return void sendError(res, 'Product not found', null, 404);
    sendSuccess(res, data);
});

export const publicEvent = wrap(async (req, res) => {
    await storePublicService.recordEvent(req.params.slug, req.body);
    sendSuccess(res, null, 'ok');
});

// ─── Owner: list my stores ───────────────────────────────────────────────────
export const myStores = wrap(async (req, res) => {
    sendSuccess(res, { stores: await storeOwnerService.listMine((req as any).user.id) });
});

// ─── Owner and admin: manage one store (needs req.storeCtx) ──────────────────
export const manageDetail = wrap(async (req, res) => {
    const ctx = req.storeCtx!;
    sendSuccess(res, { store: await serializeStore(ctx.store, { viewer: ctx.actor.kind, withUsage: true }) });
});

export const manageUpdateProfile = wrap(async (req, res) => {
    const ctx = req.storeCtx!;
    await storeContentService.updateProfile(ctx, req.body);
    sendSuccess(res, { store: await serializeStore(ctx.store, { viewer: ctx.actor.kind, withUsage: true }) }, 'Store updated');
});

export const manageUpdateEnquiry = wrap(async (req, res) => {
    const ctx = req.storeCtx!;
    await storeContentService.updateEnquiry(ctx, req.body);
    sendSuccess(res, { store: await serializeStore(ctx.store, { viewer: ctx.actor.kind, withUsage: true }) }, 'Enquiry settings saved');
});

export const manageUpdateFilterDisplay = wrap(async (req, res) => {
    const ctx = req.storeCtx!;
    await storeContentService.updateFilterDisplay(ctx, req.body);
    sendSuccess(res, { store: await serializeStore(ctx.store, { viewer: ctx.actor.kind, withUsage: true }) }, 'Filter choices saved');
});

export const manageList = wrap(async (req, res) => {
    sendSuccess(res, await storeContentService.list(req.storeCtx!, kindOf(req), req.query));
});

export const manageCreate = wrap(async (req, res) => {
    sendSuccess(res, { item: await storeContentService.create(req.storeCtx!, kindOf(req), req.body) }, 'Saved', 201);
});

export const manageGet = wrap(async (req, res) => {
    sendSuccess(res, { item: await storeContentService.get(req.storeCtx!, kindOf(req), req.params.id) });
});

export const manageUpdate = wrap(async (req, res) => {
    sendSuccess(res, { item: await storeContentService.update(req.storeCtx!, kindOf(req), req.params.id, req.body) }, 'Saved');
});

export const manageDelete = wrap(async (req, res) => {
    await storeContentService.remove(req.storeCtx!, kindOf(req), req.params.id);
    sendSuccess(res, null, 'Deleted');
});

export const manageUploadImage = wrap(async (req, res) => {
    const media = await storeMediaService.upload(req.storeCtx!, req.file?.buffer, req.body?.purpose);
    sendSuccess(res, { media }, 'Image uploaded', 201);
});

export const manageDeleteImage = wrap(async (req, res) => {
    await storeMediaService.removeUnused(req.storeCtx!, req.params.mediaId);
    sendSuccess(res, null, 'Image deleted');
});

export const manageSetLogo = wrap(async (req, res) => {
    const ctx = req.storeCtx!;
    await storeMediaService.setLogo(ctx, req.body?.media_id || null);
    sendSuccess(res, { store: await serializeStore(ctx.store, { viewer: ctx.actor.kind, withUsage: true }) }, 'Logo saved');
});

// ─── Admin: plans, add-ons ───────────────────────────────────────────────────
export const adminListPlans = wrap(async (_req, res) => {
    const [plans, addons] = await Promise.all([storePlanService.listPlans(true), storePlanService.listAddons(true)]);
    sendSuccess(res, { plans, addons, feature_labels: STORE_FEATURE_LABELS });
});
export const adminSeedPlans = wrap(async (_req, res) => {
    await storePlanService.seedDefaults();
    sendSuccess(res, null, 'Starter plans added');
});
export const adminCreatePlan = wrap(async (req, res) => sendSuccess(res, { plan: await storePlanService.createPlan(req.body) }, 'Plan created', 201));
export const adminUpdatePlan = wrap(async (req, res) => sendSuccess(res, { plan: await storePlanService.updatePlan(req.params.id, req.body) }, 'Plan saved'));
export const adminDeletePlan = wrap(async (req, res) => {
    const r = await storePlanService.deletePlan(req.params.id);
    sendSuccess(res, r, r.archived ? 'Plan is in use, so it was hidden instead' : 'Plan deleted');
});
export const adminCreateAddon = wrap(async (req, res) => sendSuccess(res, { addon: await storePlanService.createAddon(req.body) }, 'Add-on created', 201));
export const adminUpdateAddon = wrap(async (req, res) => sendSuccess(res, { addon: await storePlanService.updateAddon(req.params.id, req.body) }, 'Add-on saved'));
export const adminDeleteAddon = wrap(async (req, res) => {
    await storePlanService.deleteAddon(req.params.id);
    sendSuccess(res, null, 'Add-on deleted');
});

// ─── Admin: requests ─────────────────────────────────────────────────────────
export const adminListRequests = wrap(async (req, res) => sendSuccess(res, { requests: await storeRequestService.list(req.query) }));
export const adminApproveRequest = wrap(async (req, res) => sendSuccess(res, { store: await storeRequestService.approve(req.params.id, req.body, adminActor(req)) }, 'Store created', 201));
export const adminRejectRequest = wrap(async (req, res) => {
    await storeRequestService.reject(req.params.id, req.body, adminActor(req));
    sendSuccess(res, null, 'Request rejected');
});

// ─── Admin: stores ───────────────────────────────────────────────────────────
export const adminStats = wrap(async (_req, res) => sendSuccess(res, await storeAdminService.stats()));
export const adminListStores = wrap(async (req, res) => sendSuccess(res, await storeAdminService.list(req.query)));
export const adminCreateStore = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.create(req.body, adminActor(req)) }, 'Store created', 201));
export const adminStoreDetail = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.detail(req.params.id) }));
export const adminUpdateStore = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.updateProfile(req.params.id, req.body, adminActor(req)) }, 'Store saved'));
export const adminChangePlan = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.changePlan(req.params.id, req.body, adminActor(req)) }, 'Plan updated'));
export const adminAddAddon = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.addAddon(req.params.id, req.body, adminActor(req)) }, 'Add-on added'));
export const adminSetLimits = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.setLimitsAndFeatures(req.params.id, req.body, adminActor(req)) }, 'Limits saved'));
export const adminSetExpiry = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.setExpiry(req.params.id, req.body, adminActor(req)) }, 'Expiry updated'));
export const adminSetStatus = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.setStatus(req.params.id, req.body?.status, adminActor(req)) }, 'Status updated'));
export const adminTransferOwner = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.transferOwner(req.params.id, req.body, adminActor(req)) }, 'Owner updated'));
export const adminLinkQr = wrap(async (req, res) => sendSuccess(res, { store: await storeAdminService.linkQr(req.params.id, req.body, adminActor(req)) }, 'QR updated'));
export const adminAudit = wrap(async (req, res) => {
    const rows = await StoreAuditLog.find({ store_id: req.params.id }).sort({ created_at: -1 }).limit(100).lean();
    sendSuccess(res, { audit: rows.map((a) => ({ id: String(a._id), actor_kind: a.actor_kind, actor_name: a.actor_name, action: a.action, detail: a.detail, at: a.created_at })) });
});
