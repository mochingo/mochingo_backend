import { Request, Response, NextFunction } from 'express';
import { sendError } from '../utils/response.util.js';

/** Must run after `adminAuth`. Rejects admins whose role is not in the allowed list. */
export const requireRole = (...roles: string[]) => (req: Request, res: Response, next: NextFunction): void => {
    const admin = (req as any).admin as { role?: string } | undefined;
    if (!admin?.role || !roles.includes(admin.role)) {
        sendError(res, 'You do not have permission to do this', null, 403);
        return;
    }
    next();
};

export const requireAdminRole = requireRole('super_admin', 'admin');
