import { Router } from 'express';
import * as freeQrController from '../controllers/free-qr.controller.js';
import { userAuth } from '../middleware/user-auth.middleware.js';

const router = Router();

// Signed-in consumers only: every press of "Generate QR" on /qr-generator is recorded here.
router.post('/generations', userAuth, freeQrController.recordGeneration);

export default router;
