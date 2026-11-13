import { Request, Response } from 'express';
import { freeQrService } from '../services/free-qr.service.js';
import { validateRecordFreeQrDto } from '../dto/free-qr.dto.js';
import { sendSuccess, sendError } from '../utils/response.util.js';

// ─── Consumer: record a generation ───────────────────────────────────────────

export const recordGeneration = async (req: Request, res: Response): Promise<void> => {
    try {
        const userId = (req as any).user.id as string;
        const dto = validateRecordFreeQrDto(req.body);
        const recorded = await freeQrService.record(userId, dto);
        sendSuccess(res, recorded, 'QR generation recorded', 201);
    } catch (error) {
        const message = (error as Error).message;
        // A valid token whose account no longer exists: make the client sign in again rather than show a dead-end error.
        sendError(res, message, null, message === 'User not found' ? 401 : 400);
    }
};

// ─── Admin: stats and history ────────────────────────────────────────────────

export const getStats = async (_req: Request, res: Response): Promise<void> => {
    try {
        const stats = await freeQrService.getStats();
        sendSuccess(res, stats);
    } catch (error) {
        sendError(res, (error as Error).message);
    }
};

export const listGenerations = async (req: Request, res: Response): Promise<void> => {
    try {
        const page = Math.max(1, parseInt(String(req.query.page ?? '1'), 10) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit ?? '25'), 10) || 25));
        const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim().slice(0, 200) : undefined;
        const userId = typeof req.query.user_id === 'string' ? req.query.user_id : undefined;
        const order = req.query.order === 'asc' ? 'asc' : 'desc';
        const result = await freeQrService.list({ page, limit, q, userId, order });
        sendSuccess(res, result);
    } catch (error) {
        sendError(res, (error as Error).message);
    }
};
