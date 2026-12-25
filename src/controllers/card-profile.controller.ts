import { Request, Response, NextFunction } from 'express';
import { cardProfileService } from '../services/card-profile.service.js';
import { CardAccessError } from '../services/card-subscription.service.js';
import { validateSetupCardProfileDto } from '../dto/card-profile.dto.js';
import { sendSuccess, sendError } from '../utils/response.util.js';

export const setupCardProfile = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const userId = (req as any).user.id;
        const dto = validateSetupCardProfileDto(req.body);
        const imageBuffer = req.file?.buffer;
        const imageMimeType = req.file?.mimetype || 'image/jpeg';

        const result = await cardProfileService.setupCardProfile(userId, dto, imageBuffer, imageMimeType);
        sendSuccess(res, result, 'Digital card profile successfully saved');
    } catch (error) {
        if (error instanceof CardAccessError) {
            // e.g. an expired premium template: the frontend reads `data.code` to offer "Renew".
            sendError(res, error.message, { code: error.code }, error.status);
            return;
        }
        sendError(res, (error as Error).message, null, 400);
    }
};

export const getCardProfileByToken = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const { token } = req.params;
        const result = await cardProfileService.getCardProfileByToken(token);

        // A card can become unavailable at any moment (expiry, revocation). Never let a browser or CDN keep a copy.
        res.set('Cache-Control', 'no-store, max-age=0');

        if (!result) {
            sendError(res, 'Digital card profile not found', null, 404);
            return;
        }

        sendSuccess(res, result);
    } catch (error) {
        sendError(res, (error as Error).message, null, 400);
    }
};

export const getMyCards = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const userId = (req as any).user.id;
        const cards = await cardProfileService.getMyCards(userId);
        sendSuccess(res, { cards });
    } catch (error) {
        sendError(res, (error as Error).message, null, 400);
    }
};
