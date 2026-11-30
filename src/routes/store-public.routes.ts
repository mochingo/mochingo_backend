import { Router } from 'express';
import * as c from '../controllers/store.controller.js';
import { userAuth } from '../middleware/user-auth.middleware.js';

const router = Router();

// Pricing page data and purchase requests (no login).
router.get('/plans', c.publicPlans);
// Needs a Google-signed-in consumer: their name and email go on the request.
router.post('/requests', userAuth, c.publicCreateRequest);

// The public catalog a customer sees after scanning.
router.get('/public/:slug', c.publicCatalog);
router.get('/public/:slug/products', c.publicProducts);
router.get('/public/:slug/products/:productId', c.publicProduct);
router.post('/public/:slug/events', c.publicEvent);

export default router;
