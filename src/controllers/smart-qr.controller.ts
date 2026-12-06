import { Request, Response } from 'express';
import { sendError, sendSuccess } from '../utils/response.util.js';
import { HttpError } from '../utils/smart-qr.util.js';

/**
 * Wraps a Smart QR handler: its return value becomes `data`. Expected problems (HttpError) reach the user with
 * their status; anything else is logged and answered with a generic message.
 */
export const handle = (fn: (req: Request) => Promise<unknown>, successStatus = 200) =>
    async (req: Request, res: Response): Promise<void> => {
        try {
            sendSuccess(res, await fn(req), 'Success', successStatus);
        } catch (error) {
            if (error instanceof HttpError) {
                sendError(res, error.message, null, error.status);
                return;
            }
            console.error('Smart QR request failed:', error);
            sendError(res, 'Something went wrong. Please try again.');
        }
    };

export const consumerId = (req: Request): string => (req as any).user.id as string;
export const adminId = (req: Request): string => (req as any).admin.id as string;
