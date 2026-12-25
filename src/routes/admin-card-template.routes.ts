import { Router } from 'express';
import { adminAuth } from '../middleware/admin-auth.middleware.js';
import { requireAdminRole } from '../middleware/require-role.middleware.js';
import { adminId, cardHandle } from '../controllers/card-studio.controller.js';
import {
    adminActor,
    extendSubscription,
    getSubscriptionAdmin,
    grantSubscription,
    listAuditAdmin,
    listOrdersAdmin,
    listSubscriptionsAdmin,
    listTemplatesAdmin,
    reapplyOrder,
    restoreSubscription,
    revokeSubscription,
    setSubscriptionDates,
    updateTemplate,
} from '../services/card-subscription-admin.service.js';

/** Mounted at /api/admin/card-templates. super_admin and admin only (sales_staff is refused). */
const router = Router();
router.use(adminAuth, requireAdminRole);

const act = async (req: Parameters<typeof adminId>[0]) => adminActor(adminId(req));

router.get('/', cardHandle(() => listTemplatesAdmin()));
router.patch('/:key', cardHandle(async (req) => updateTemplate(await act(req), req.params.key, req.body ?? {})));

router.get('/subscriptions', cardHandle((req) => listSubscriptionsAdmin(req.query)));
router.post('/subscriptions/grant', cardHandle(async (req) => grantSubscription(await act(req), req.body ?? {}), 201));
router.get('/subscriptions/:id', cardHandle((req) => getSubscriptionAdmin(req.params.id)));
router.patch('/subscriptions/:id', cardHandle(async (req) => setSubscriptionDates(await act(req), req.params.id, req.body ?? {})));
router.post('/subscriptions/:id/extend', cardHandle(async (req) => extendSubscription(await act(req), req.params.id, req.body ?? {})));
router.post('/subscriptions/:id/revoke', cardHandle(async (req) => revokeSubscription(await act(req), req.params.id, req.body ?? {})));
router.post('/subscriptions/:id/restore', cardHandle(async (req) => restoreSubscription(await act(req), req.params.id, req.body ?? {})));

router.get('/orders', cardHandle((req) => listOrdersAdmin(req.query)));
router.post('/orders/:id/reapply', cardHandle(async (req) => reapplyOrder(await act(req), req.params.id)));
router.get('/audit', cardHandle((req) => listAuditAdmin(req.query)));

export default router;
