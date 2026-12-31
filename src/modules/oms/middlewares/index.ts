import type { NextFunction, Request, RequestHandler, Response } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { sendError } from '../../../utils/response.util.js';
import { ensureOmsReady } from '../bootstrap.js';
import { omsConfig } from '../config.js';
import type { Permission } from '../constants/permissions.js';
import { authService } from '../services/auth.service.js';
import { actorOf, type OmsRequest } from '../types/index.js';
import { forbidden, OmsError } from '../utils/oms-error.js';

/** Express 4 does not catch rejected promises. */
export const handle = (fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler => (req, res, next) => {
    fn(req, res).catch(next);
};

export const omsReady: RequestHandler = (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    ensureOmsReady().then(() => next(), next);
};

const signedIn = (allowPasswordChange: boolean): RequestHandler => (req, _res, next) => {
    const header = req.headers.authorization ?? '';
    if (!header.startsWith('Bearer ')) return next(new OmsError('Please sign in', 401));
    authService.authenticate(header.slice(7), req.ip ?? '').then((actor) => {
        if (actor.must_change_password && !allowPasswordChange) {
            return next(new OmsError('Choose a new password first', 403, { code: 'PASSWORD_CHANGE_REQUIRED' }));
        }
        (req as OmsRequest).oms = actor;
        next();
    }, next);
};
export const omsAuth = signedIn(false);
/** For the few routes that must work while a new password is still pending. */
export const omsAuthPending = signedIn(true);

/** Passes when the employee has at least one of the permissions. */
export const allow = (...any: Permission[]): RequestHandler => (req, _res, next) =>
    next(any.some((p) => actorOf(req).permissions.has(p)) ? undefined : forbidden());
/** Passes only with every one of them. */
export const allowAll = (...all: Permission[]): RequestHandler => (req, _res, next) =>
    next(all.every((p) => actorOf(req).permissions.has(p)) ? undefined : forbidden());
/** Employees, roles and settings are for the Admin role itself, so nobody can be handed the power to promote themselves. */
export const adminOnly: RequestHandler = (req, _res, next) => next(actorOf(req).role === 'admin' ? undefined : forbidden());

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: omsConfig.maxUploadBytes, files: 1, fields: 5 } });
export const singleFile: RequestHandler = (req, res, next) =>
    upload.single('file')(req, res, (err: unknown) => {
        if (!err) return next();
        const tooLarge = (err as { code?: string }).code === 'LIMIT_FILE_SIZE';
        next(new OmsError(tooLarge ? `The file is too large. The limit is ${omsConfig.maxUploadBytes / 1024 / 1024} MB.` : 'Could not read the file'));
    });

export const checkIds: RequestHandler = (req, _res, next) => {
    const bad = Object.entries(req.params).find(([name, value]) => /id$/i.test(name) && !/^[a-f\d]{24}$/i.test(value));
    next(bad ? new OmsError('Not found', 404) : undefined);
};

/** Last stop for OMS errors. Only messages written for employees leave the server. */
export const omsErrorHandler = (err: any, _req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof OmsError) {
        sendError(res, err.message, err.details, err.status);
    } else if (err instanceof mongoose.Error.ValidationError) {
        const first = Object.values(err.errors)[0];
        sendError(res, first?.message ?? 'Some fields are not valid', Object.entries(err.errors).map(([field, e]) => ({ field, message: e.message })), 422);
    } else if (err instanceof mongoose.Error.CastError) {
        sendError(res, 'Some fields are not valid', null, 422);
    } else if (err instanceof mongoose.Error.VersionError) {
        sendError(res, 'Someone else just changed this. Please reload and try again.', null, 409);
    } else if (err?.code === 11000) {
        sendError(res, 'This entry already exists', { fields: Object.keys(err.keyPattern ?? {}) }, 409);
    } else {
        console.error('❌ OMS error:', err);
        sendError(res, 'Something went wrong. Please try again.', null, 500);
    }
};
