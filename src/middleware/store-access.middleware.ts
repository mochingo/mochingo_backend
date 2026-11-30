import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import Store from '../models/Store.js';
import User from '../models/User.js';
import Admin from '../models/Admin.js';
import { storeOwnerService } from '../services/store-owner.service.js';
import { StoreCtx } from '../services/store-content.service.js';
import { sendError } from '../utils/response.util.js';

declare module 'express-serve-static-core' {
    interface Request {
        storeCtx?: StoreCtx;
    }
}

/**
 * Resolves `req.storeCtx` from `:storeId`.
 *  - owner routes (after `userAuth`): the store must belong to the signed-in user.
 *  - admin routes (after `adminAuth` + role guard): any store; `?override=1` (or body.override_limits) skips plan limits.
 */
export const resolveStoreAccess = (mode: 'owner' | 'admin') => async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const storeId = String(req.params.storeId || '');
        if (mode === 'owner') {
            const authUser = (req as any).user as { id: string };
            const store = await storeOwnerService.findOwned(authUser.id, storeId);
            if (!store) return void sendError(res, 'Store not found', null, 404);
            const user = await User.findById(authUser.id).select('name').lean();
            req.storeCtx = { store, actor: { kind: 'owner', id: authUser.id, name: user?.name || 'Owner' }, overrideLimits: false };
        } else {
            if (!mongoose.isValidObjectId(storeId)) return void sendError(res, 'Store not found', null, 404);
            const store = await Store.findById(storeId);
            if (!store) return void sendError(res, 'Store not found', null, 404);
            const payload = (req as any).admin as { id: string };
            const admin = await Admin.findById(payload.id).select('name').lean();
            const override = String(req.query.override ?? req.body?.override_limits ?? '') === '1' || req.body?.override_limits === true;
            req.storeCtx = { store, actor: { kind: 'admin', id: payload.id, name: admin?.name || 'Admin' }, overrideLimits: override };
        }
        next();
    } catch (error) {
        sendError(res, (error as Error).message, null, 400);
    }
};
