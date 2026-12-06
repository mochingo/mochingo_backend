import { Request, Response, NextFunction } from 'express';
import { sendError } from '../utils/response.util.js';

/** Small in-memory limiter (per server process), keyed by signed-in user or client address. */
export const rateLimit = (max: number, windowMs: number) => {
    const hits = new Map<string, { count: number; reset: number }>();
    return (req: Request, res: Response, next: NextFunction): void => {
        const now = Date.now();
        if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
        const key = (req as any).user?.id ?? req.ip ?? 'unknown';
        const entry = hits.get(key);
        if (!entry || entry.reset <= now) {
            hits.set(key, { count: 1, reset: now + windowMs });
            next();
            return;
        }
        if (++entry.count > max) {
            sendError(res, 'Too many requests. Please wait a moment and try again.', null, 429);
            return;
        }
        next();
    };
};
