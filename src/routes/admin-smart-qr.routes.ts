import { Router } from 'express';
import { adminAuth } from '../middleware/admin-auth.middleware.js';
import { requireAdminRole } from '../middleware/require-role.middleware.js';
import { adminId, handle } from '../controllers/smart-qr.controller.js';
import * as admin from '../services/smart-qr-admin.service.js';
import { getSettings } from '../services/smart-qr-catalog.service.js';
import { analytics, createCode, getCode, updateCode } from '../services/smart-qr-code.service.js';

/** Mounted at /api/admin/smart-qr. super_admin and admin only. */
const router = Router();
router.use(adminAuth, requireAdminRole);

router.get('/stats', handle(() => admin.stats()));
router.get('/settings', handle(async () => admin.settingsDto(await getSettings())));
router.put('/settings', handle((req) => admin.updateSettings(adminId(req), req.body ?? {})));

router.get('/packages', handle(() => admin.listPackages()));
router.post('/packages', handle((req) => admin.savePackage(adminId(req), null, req.body), 201));
router.put('/packages/:id', handle((req) => admin.savePackage(adminId(req), req.params.id, req.body)));
router.delete('/packages/:id', handle((req) => admin.removePackage(adminId(req), req.params.id)));

router.get('/coupons', handle(() => admin.listCoupons()));
router.post('/coupons', handle((req) => admin.saveCoupon(adminId(req), null, req.body), 201));
router.put('/coupons/:id', handle((req) => admin.saveCoupon(adminId(req), req.params.id, req.body)));
router.delete('/coupons/:id', handle((req) => admin.removeCoupon(adminId(req), req.params.id)));

router.get('/orders', handle((req) => admin.listOrdersAdmin(req.query)));
router.post('/orders', handle((req) => admin.createOfflinePurchase(adminId(req), req.body ?? {}), 201));
router.get('/orders/:id', handle((req) => admin.getOrderAdmin(req.params.id)));
router.post('/orders/:id/cancel', handle((req) => admin.cancelOrderAdmin(adminId(req), req.params.id)));

router.get('/licences', handle((req) => admin.listLicences(req.query)));
router.post('/licences/delete-expired', handle((req) => admin.deleteExpiredLicences(adminId(req), req.body?.ids)));
router.get('/licences/:id', handle((req) => admin.licenceDetail(req.params.id)));
router.patch('/licences/:id', handle((req) => admin.updateLicence(adminId(req), req.params.id, req.body ?? {})));
router.post('/licences/:id/renew', handle((req) => admin.renewForCustomer(adminId(req), req.params.id, req.body ?? {})));
router.post('/licences/:id/upgrade', handle((req) => admin.upgradeForCustomer(adminId(req), req.params.id, req.body ?? {})));

// QR codes on behalf of a customer (null user = admin: no expiry or slot limits).
router.post('/qrs', handle(async (req) => {
    const qr = await createCode(null, req.body ?? {});
    await admin.audit(adminId(req), 'qr.create', `Created QR "${qr.label}" (${qr.token}) for a customer`);
    return qr;
}, 201));
router.get('/qrs/:id', handle((req) => getCode(null, req.params.id)));
router.patch('/qrs/:id', handle(async (req) => {
    const qr = await updateCode(null, req.params.id, req.body ?? {});
    await admin.audit(adminId(req), 'qr.update', `Edited QR "${qr.label}" (${qr.token})`);
    return qr;
}));
router.delete('/qrs/:id', handle((req) => admin.deleteExpiredCode(adminId(req), req.params.id)));
router.get('/qrs/:id/analytics', handle((req) => analytics(null, req.params.id, req.query.days)));

router.post('/scans/clear', handle((req) => admin.clearScans(adminId(req), req.body ?? {})));
router.get('/audit', handle((req) => admin.listAudit(req.query)));

export default router;
