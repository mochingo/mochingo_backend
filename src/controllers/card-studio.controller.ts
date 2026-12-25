import { Request, Response } from 'express';
import { sendError, sendSuccess } from '../utils/response.util.js';
import { HttpError } from '../utils/smart-qr.util.js';
import { CardAccessError } from '../services/card-subscription.service.js';

/**
 * Wraps a Card Studio handler: its return value becomes `data`. Expected problems (HttpError) reach the user with
 * their status. A CardAccessError also sends `data.code` ("subscription_expired", ...) so the frontend can react.
 * Anything unexpected is logged and answered with a generic message.
 */
export const cardHandle = (fn: (req: Request) => Promise<unknown>, successStatus = 200) =>
    async (req: Request, res: Response): Promise<void> => {
        try {
            sendSuccess(res, await fn(req), 'Success', successStatus);
        } catch (error) {
            if (error instanceof CardAccessError) {
                sendError(res, error.message, { code: error.code }, error.status);
                return;
            }
            if (error instanceof HttpError) {
                sendError(res, error.message, null, error.status);
                return;
            }
            console.error('Card Studio request failed:', error);
            sendError(res, 'Something went wrong. Please try again.');
        }
    };

export const consumerId = (req: Request): string => (req as any).user.id as string;
export const optionalConsumerId = (req: Request): string | undefined => (req as any).user?.id as string | undefined;
export const adminId = (req: Request): string => (req as any).admin.id as string;
