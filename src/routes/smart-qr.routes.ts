import { Router } from 'express';
import { userAuth } from '../middleware/user-auth.middleware.js';
import { rateLimit } from '../middleware/rate-limit.middleware.js';
import { consumerId, handle } from '../controllers/smart-qr.controller.js';
import { buildQuote, publicCatalog } from '../services/smart-qr-catalog.service.js';
import { cancelOwnOrder, createOrder, listOrders, orderDto, ownedOrder, testPay } from '../services/smart-qr-order.service.js';
import { analytics, createCode, createManyCodes, dashboard, getCode, resolveScan, updateCode } from '../services/smart-qr-code.service.js';
import { changeDemo, createDemo, demoStatus, endDemo, resolveDemo } from '../services/smart-qr-demo.service.js';
import { testPaymentsEnabled } from '../config/smart-qr.config.js';

/** Public: pricing, price preview and scan resolution. Mounted at /api/smart-qr. */
export const smartQrPublicRoutes = Router();

smartQrPublicRoutes.get('/catalog', handle(() => publicCatalog()));
// Signed-out visitors can price a new purchase; renewals and upgrades need the signed-in route below.
// (buildQuote answers 401 for those without a user.)
smartQrPublicRoutes.post('/quote', rateLimit(120, 60_000), handle((req) => buildQuote(req.body ?? {})));
// POST so that link-preview prefetching of a URL can never reach the counter.
smartQrPublicRoutes.post('/resolve/:token', handle((req) =>
    resolveScan(req.params.token, typeof req.body?.user_agent === 'string' ? req.body.user_agent : req.headers['user-agent'])
));

// "Try it" demo: no sign-in, held in memory only, expires by itself. The edit key is sent in the body.
smartQrPublicRoutes.post('/demo', rateLimit(10, 10 * 60_000), handle(async (req) => createDemo(req.body?.destination_url), 201));
const demoActions = rateLimit(90, 60_000);
smartQrPublicRoutes.post('/demo/:token/status', demoActions, handle(async (req) => demoStatus(req.params.token, req.body?.edit_key)));
smartQrPublicRoutes.post('/demo/:token/change', demoActions, handle(async (req) => changeDemo(req.params.token, req.body?.edit_key, req.body?.destination_url)));
smartQrPublicRoutes.post('/demo/:token/end', demoActions, handle(async (req) => endDemo(req.params.token, req.body?.edit_key)));
smartQrPublicRoutes.post('/demo/:token/resolve', handle(async (req) =>
    resolveDemo(req.params.token, typeof req.body?.user_agent === 'string' ? req.body.user_agent : req.headers['user-agent'])
));

/** Signed-in customers. Mounted at /api/consumer/smart-qr. */
export const smartQrConsumerRoutes = Router();
smartQrConsumerRoutes.use(userAuth);

const writes = rateLimit(40, 60_000);

smartQrConsumerRoutes.post('/quote', rateLimit(120, 60_000), handle((req) => buildQuote(req.body ?? {}, consumerId(req))));
smartQrConsumerRoutes.get('/orders', handle((req) => listOrders(consumerId(req))));
smartQrConsumerRoutes.post('/orders', writes, handle((req) => createOrder(consumerId(req), req.body ?? {}), 201));
smartQrConsumerRoutes.get('/orders/:id', handle(async (req) => ({
    ...orderDto(await ownedOrder(consumerId(req), req.params.id)),
    test_payments: testPaymentsEnabled(),
})));
smartQrConsumerRoutes.post('/orders/:id/cancel', writes, handle((req) => cancelOwnOrder(consumerId(req), req.params.id)));
// DUMMY payment until a gateway is chosen (refused unless test payments are enabled).
smartQrConsumerRoutes.post('/orders/:id/test-pay', writes, handle((req) => testPay(consumerId(req), req.params.id, req.body?.outcome)));

smartQrConsumerRoutes.get('/dashboard', handle((req) => dashboard(consumerId(req))));
smartQrConsumerRoutes.post('/qrs', writes, handle((req) => createCode(consumerId(req), req.body ?? {}), 201));
smartQrConsumerRoutes.post('/qrs/bulk', rateLimit(10, 60_000), handle((req) => createManyCodes(consumerId(req), req.body ?? {}), 201));
smartQrConsumerRoutes.get('/qrs/:id', handle((req) => getCode(consumerId(req), req.params.id)));
smartQrConsumerRoutes.patch('/qrs/:id', writes, handle((req) => updateCode(consumerId(req), req.params.id, req.body ?? {})));
smartQrConsumerRoutes.get('/qrs/:id/analytics', handle((req) => analytics(consumerId(req), req.params.id, req.query.days)));
