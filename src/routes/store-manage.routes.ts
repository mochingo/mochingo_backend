import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import * as c from '../controllers/store.controller.js';
import { MAX_IMAGE_BYTES } from '../config/store.config.js';
import { sendError } from '../utils/response.util.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });

/** Turns multer's size error into the same friendly message the service uses. */
const singleImage = (req: Request, res: Response, next: NextFunction): void => {
    upload.single('image')(req, res, (err: unknown) => {
        if (!err) return next();
        const code = (err as { code?: string }).code;
        sendError(res, code === 'LIMIT_FILE_SIZE' ? 'Image is too large. The limit is 3 MB per photo.' : 'Could not read the image', null, 400);
    });
};

/**
 * Everything an owner (or an admin acting on their behalf) can do inside one store.
 * Mounted twice with different auth + `resolveStoreAccess`, so owner and admin share one implementation.
 */
export const buildManageRouter = (): Router => {
    const r = Router({ mergeParams: true });

    r.get('/', c.manageDetail);
    r.patch('/profile', c.manageUpdateProfile);
    r.patch('/enquiry', c.manageUpdateEnquiry);
    r.patch('/storefront-filters', c.manageUpdateFilterDisplay);

    r.post('/media', singleImage, c.manageUploadImage);
    r.delete('/media/:mediaId', c.manageDeleteImage);
    r.put('/logo', c.manageSetLogo);

    // kind: products | categories | brands | filters | banners
    r.get('/:kind', c.manageList);
    r.post('/:kind', c.manageCreate);
    r.get('/:kind/:id', c.manageGet);
    r.patch('/:kind/:id', c.manageUpdate);
    r.delete('/:kind/:id', c.manageDelete);

    return r;
};
