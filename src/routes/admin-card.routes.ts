import { Router } from 'express';
import * as adminCardController from '../controllers/admin-card.controller.js';
import { adminAuth } from '../middleware/admin-auth.middleware.js';
import { requireAdminRole } from '../middleware/require-role.middleware.js';

const router = Router();

// All routes require a signed-in super_admin or admin. sales_staff cannot see or change customers' cards.
router.use(adminAuth, requireAdminRole);

router.get('/', adminCardController.listCards);
router.get('/:id', adminCardController.getCard);
router.patch('/:id', adminCardController.updateCard);
router.delete('/:id', adminCardController.deleteCard);

export default router;
