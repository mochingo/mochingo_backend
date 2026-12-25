import { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../utils/token.util.js';
import { sendError } from '../utils/response.util.js';

export const userAuth = (req: Request, res: Response, next: NextFunction): void => {
    try {
        const authHeaderToken = req.headers.authorization?.split(' ')[1];
        const cookieToken = req.cookies?.mochingo_consumer_token;
        const token = authHeaderToken || cookieToken;

        if (!token) {
            sendError(res, 'Authentication required', null, 401);
            return;
        }

        const decoded = verifyToken(token);
        if (decoded.role !== 'consumer') {
            sendError(res, 'Invalid user role', null, 403);
            return;
        }

        (req as any).user = decoded;
        next();
    } catch (error) {
        sendError(res, 'Invalid or expired token', null, 401);
    }
};

/** Like `userAuth`, but a visitor who is not signed in (or has a bad token) simply continues without `req.user`. */
export const optionalUserAuth = (req: Request, _res: Response, next: NextFunction): void => {
    try {
        const token = req.headers.authorization?.split(' ')[1] || req.cookies?.mochingo_consumer_token;
        if (token) {
            const decoded = verifyToken(token);
            if (decoded.role === 'consumer') (req as any).user = decoded;
        }
    } catch {
        // not signed in: carry on as a visitor
    }
    next();
};
