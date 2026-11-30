import { Router } from 'express';
import * as c from '../controllers/store.controller.js';
import { adminAuth } from '../middleware/admin-auth.middleware.js';
import { requireAdminRole } from '../middleware/require-role.middleware.js';
import { resolveStoreAccess } from '../middleware/store-access.middleware.js';
import { buildManageRouter } from './store-manage.routes.js';

const router = Router();

// Super admin and admin only. Sales staff are not allowed here.
router.use(adminAuth, requireAdminRole);

// Plans and add-ons
router.get('/plans', c.adminListPlans);
router.post('/plans/seed', c.adminSeedPlans);
router.post('/plans', c.adminCreatePlan);
router.patch('/plans/:id', c.adminUpdatePlan);
router.delete('/plans/:id', c.adminDeletePlan);
router.post('/addons', c.adminCreateAddon);
router.patch('/addons/:id', c.adminUpdateAddon);
router.delete('/addons/:id', c.adminDeleteAddon);

// Purchase requests
router.get('/requests', c.adminListRequests);
router.post('/requests/:id/approve', c.adminApproveRequest);
router.post('/requests/:id/reject', c.adminRejectRequest);

// Stores
router.get('/stats', c.adminStats);
router.get('/', c.adminListStores);
router.post('/', c.adminCreateStore);
router.get('/:id', c.adminStoreDetail);
router.patch('/:id', c.adminUpdateStore);
router.put('/:id/plan', c.adminChangePlan);
router.post('/:id/addons', c.adminAddAddon);
router.put('/:id/limits', c.adminSetLimits);
router.put('/:id/expiry', c.adminSetExpiry);
router.put('/:id/status', c.adminSetStatus);
router.put('/:id/owner', c.adminTransferOwner);
router.put('/:id/qr', c.adminLinkQr);
router.get('/:id/audit', c.adminAudit);

// Edit any store's content exactly like its owner would. `?override=1` skips plan limits.
router.use('/:storeId/manage', resolveStoreAccess('admin'), buildManageRouter());

export default router;
