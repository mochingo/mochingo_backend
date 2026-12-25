import { Router } from 'express';
import multer from 'multer';
import * as cardProfileController from '../controllers/card-profile.controller.js';
import { adminId, cardHandle, consumerId, optionalConsumerId } from '../controllers/card-studio.controller.js';
import { optionalUserAuth, userAuth } from '../middleware/user-auth.middleware.js';
import { rateLimit } from '../middleware/rate-limit.middleware.js';
import { getOwnerDesign, listCatalog, saveOwnerDesign, uploadCardImage } from '../services/card-design.service.js';
import { discardTemplatePhotos } from '../services/card-photos.service.js';
import { createShowcaseItem, deleteShowcaseItem, getPublicShowcase, getPublicShowcaseItem, listOwnerShowcase, reorderShowcase, updateShowcaseItem } from '../services/card-showcase.service.js';
import { sendError, sendSuccess } from '../utils/response.util.js';
import { listUserSubscriptions } from '../services/card-subscription.service.js';
import { cancelOwnOrder, createOnlineOrder, listUserOrders, payWithProvider } from '../services/card-order.service.js';

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 2 * 1024 * 1024 }, // 2MB — images are compressed client-side before upload
    fileFilter: (_req, file, cb) => cb(null, ALLOWED_IMAGE_TYPES.includes(file.mimetype)),
});

const router = Router();
void adminId;

// Public route to fetch card profile by QR token
router.get('/public/:token', cardProfileController.getCardProfileByToken);

// Public showcase pages (menu, projects...). Never cached; 404 for anything a visitor may not see right now.
const publicShowcase = (load: (req: any) => Promise<unknown | null>) => async (req: any, res: any) => {
    res.set('Cache-Control', 'no-store, max-age=0');
    try {
        const data = await load(req);
        if (!data) return sendError(res, 'Page not found', null, 404);
        sendSuccess(res, data);
    } catch (error) {
        console.error('Public showcase failed:', error);
        sendError(res, 'Something went wrong. Please try again.');
    }
};
router.get('/public/:token/showcase', publicShowcase((req) => getPublicShowcase(req.params.token, req.query.link)));
router.get('/public/:token/showcase/:id', publicShowcase((req) => getPublicShowcaseItem(req.params.token, req.params.id, req.query.link)));

// Protected route to setup/update card profile (accepts multipart/form-data for photo)
router.post('/setup', userAuth, upload.single('photo'), cardProfileController.setupCardProfile);

// Protected route to get user's cards
router.get('/my-cards', userAuth, cardProfileController.getMyCards);

// ─── Card Studio: templates, subscriptions, orders ───────────────────────────
// Templates for the gallery. Public; if the visitor is signed in, their subscriptions are included.
router.get('/templates', optionalUserAuth, cardHandle((req) => listCatalog(optionalConsumerId(req))));

router.get('/subscriptions', userAuth, cardHandle((req) => listUserSubscriptions(consumerId(req))));
router.get('/orders', userAuth, cardHandle((req) => listUserOrders(consumerId(req))));

const orderWrites = rateLimit(20, 60_000);
router.post('/templates/:key/orders', userAuth, orderWrites, cardHandle((req) => createOnlineOrder(consumerId(req), req.params.key), 201));
// Development/test only: simulate the payment result. Answers 404 anywhere the dummy provider is switched off.
router.post('/orders/:id/dummy-pay', userAuth, orderWrites, cardHandle((req) => payWithProvider(consumerId(req), req.params.id, req.body)));
router.post('/orders/:id/cancel', userAuth, orderWrites, cardHandle((req) => cancelOwnOrder(consumerId(req), req.params.id)));

// ─── Card Studio: the owner's design (template and colours) ──────────────────
router.get('/:token/design', userAuth, cardHandle((req) => getOwnerDesign(consumerId(req), req.params.token)));
router.put('/:token/design', userAuth, rateLimit(60, 60_000), cardHandle((req) => saveOwnerDesign(consumerId(req), req.params.token, req.body ?? {})));

// ─── Card Studio: showcase items (menu, projects...) managed by the owner ────
const showcaseWrites = rateLimit(120, 60_000);
router.get('/:token/showcase', userAuth, cardHandle((req) => listOwnerShowcase(consumerId(req), req.params.token, req.query.template_key)));
router.post('/:token/showcase', userAuth, showcaseWrites, cardHandle((req) => createShowcaseItem(consumerId(req), req.params.token, req.body ?? {}), 201));
router.put('/:token/showcase/order', userAuth, showcaseWrites, cardHandle((req) => reorderShowcase(consumerId(req), req.params.token, req.body ?? {})));
router.put('/:token/showcase/:id', userAuth, showcaseWrites, cardHandle((req) => updateShowcaseItem(consumerId(req), req.params.token, req.params.id, req.body ?? {})));
router.delete('/:token/showcase/:id', userAuth, showcaseWrites, cardHandle((req) => deleteShowcaseItem(consumerId(req), req.params.token, req.params.id)));

// One photo for the editor (profile photo, cover, portrait, logo, gallery...). Returns its address; "Save changes" attaches it.
router.post('/:token/images', userAuth, rateLimit(40, 60_000), upload.single('image'), cardHandle((req) =>
    uploadCardImage(consumerId(req), req.params.token, String(req.body?.template_key ?? ''), String(req.body?.slot ?? ''), req.file?.buffer)
));

// Deletes one (not live) template's photos for good, from the card and from Cloudinary.
router.post('/:token/discard-photos', userAuth, rateLimit(20, 60_000), cardHandle((req) =>
    discardTemplatePhotos(consumerId(req), req.params.token, req.body?.template_key, req.body?.urls)
));

export default router;
