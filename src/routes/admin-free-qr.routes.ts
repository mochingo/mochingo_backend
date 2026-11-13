import { Router } from 'express';
import * as freeQrController from '../controllers/free-qr.controller.js';
import { adminAuth } from '../middleware/admin-auth.middleware.js';

const router = Router();

router.use(adminAuth);

router.get('/stats', freeQrController.getStats);
router.get('/generations', freeQrController.listGenerations);

export default router;
