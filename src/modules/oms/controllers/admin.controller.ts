import type { Request, Response } from 'express';
import { sendSuccess } from '../../../utils/response.util.js';
import { CURRENCY_CODES } from '../constants/order.constants.js';
import { activityService } from '../services/activity.service.js';
import { daySummary } from '../services/day.service.js';
import { dashboardService } from '../services/dashboard.service.js';
import { fileService } from '../services/file.service.js';
import { orderService } from '../services/order.service.js';
import { reportService } from '../services/report.service.js';
import { orderSourceService, salesPersonService } from '../services/sales.service.js';
import { settingsService } from '../services/settings.service.js';
import { userService } from '../services/user.service.js';
import { actorOf } from '../types/index.js';
import { INLINE_MIMES } from '../utils/file-type.js';
import { OmsError } from '../utils/oms-error.js';
import { bodyOf, queryOf } from '../validators/validate.js';

export const userController = {
    list: async (_req: Request, res: Response) => sendSuccess(res, await userService.list()),
    options: async (_req: Request, res: Response) => sendSuccess(res, await userService.options()),
    create: async (req: Request, res: Response) => sendSuccess(res, await userService.create(actorOf(req), bodyOf(req)), 'Employee added', 201),
    update: async (req: Request, res: Response) => sendSuccess(res, await userService.update(actorOf(req), req.params.id, bodyOf(req)), 'Employee updated'),
    resetPassword: async (req: Request, res: Response) => sendSuccess(res, await userService.resetPassword(actorOf(req), req.params.id, bodyOf(req).password), 'Password reset'),
    roles: async (_req: Request, res: Response) => sendSuccess(res, await userService.roles()),
    setRole: async (req: Request, res: Response) => sendSuccess(res, await userService.setRolePermissions(actorOf(req), req.params.key, bodyOf(req).permissions), 'Role updated'),
};

export const reportController = {
    dashboard: async (req: Request, res: Response) => sendSuccess(res, await dashboardService.get(actorOf(req), queryOf(req))),
    day: async (req: Request, res: Response) => sendSuccess(res, await daySummary(queryOf(req).date)),
    notifications: async (req: Request, res: Response) => sendSuccess(res, await dashboardService.notifications(actorOf(req))),
    get: async (req: Request, res: Response) => sendSuccess(res, await reportService.get(actorOf(req), req.params.name, queryOf(req))),
    export: async (req: Request, res: Response) => {
        const { file, mime, body } = await reportService.export(actorOf(req), req.params.name, queryOf(req));
        res.setHeader('Content-Type', mime);
        res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
        res.send(body);
    },
    activity: async (req: Request, res: Response) => sendSuccess(res, await activityService.list(queryOf(req))),
};

export const settingsController = {
    /** What every screen needs. Conversion rates are only useful to people who see sales figures. */
    get: async (req: Request, res: Response) => {
        const { conversion_rates, ...settings } = await settingsService.get();
        const actor = actorOf(req);
        const rates = actor.role === 'admin' || [...actor.permissions].some((p) => p.startsWith('reports.'));
        sendSuccess(res, { ...settings, ...(rates ? { conversion_rates } : {}), supported_currencies: CURRENCY_CODES });
    },
    update: async (req: Request, res: Response) => sendSuccess(res, await settingsService.update(actorOf(req), bodyOf(req)), 'Settings saved'),
};

export const salesController = {
    persons: async (req: Request, res: Response) => sendSuccess(res, await salesPersonService.listFor(actorOf(req))),
    createPerson: async (req: Request, res: Response) => sendSuccess(res, await salesPersonService.create(actorOf(req), bodyOf(req)), 'Sales person added', 201),
    updatePerson: async (req: Request, res: Response) => sendSuccess(res, await salesPersonService.update(actorOf(req), req.params.id, bodyOf(req)), 'Sales person updated'),
    sources: async (_req: Request, res: Response) => sendSuccess(res, await orderSourceService.list()),
    createSource: async (req: Request, res: Response) => sendSuccess(res, await orderSourceService.create(actorOf(req), bodyOf(req)), 'Order source added', 201),
    updateSource: async (req: Request, res: Response) => sendSuccess(res, await orderSourceService.update(actorOf(req), req.params.id, bodyOf(req)), 'Order source updated'),
};

export const fileController = {
    upload: async (req: Request, res: Response) => {
        const purpose = req.body?.purpose;
        if (purpose !== 'order' && purpose !== 'product') throw new OmsError('Unknown file purpose');
        sendSuccess(res, await fileService.upload(actorOf(req), purpose, req.file), 'File uploaded', 201);
    },
    download: async (req: Request, res: Response) => {
        const actor = actorOf(req);
        const { file, stream } = await fileService.open(actor, req.params.id, (orderId) => orderService.canSee(actor, orderId));
        const inline = INLINE_MIMES.includes(file.mime);
        res.setHeader('Content-Type', inline ? file.mime : 'application/octet-stream');
        res.setHeader('Content-Length', file.bytes);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.original_name)}`);
        stream.on('error', (err) => {
            console.error('OMS: file download interrupted:', err.message);
            res.destroy();
        });
        stream.pipe(res);
    },
    discard: async (req: Request, res: Response) => sendSuccess(res, await fileService.discard(actorOf(req), req.params.id), 'File removed'),
};
