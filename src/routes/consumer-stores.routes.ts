import { Router } from 'express';
import * as c from '../controllers/store.controller.js';
import { userAuth } from '../middleware/user-auth.middleware.js';
import { resolveStoreAccess } from '../middleware/store-access.middleware.js';
import { buildManageRouter } from './store-manage.routes.js';

const router = Router();

// The signed-in owner's stores (powers the store switcher).
router.get('/', userAuth, c.myStores);
router.use('/:storeId', userAuth, resolveStoreAccess('owner'), buildManageRouter());

export default router;
