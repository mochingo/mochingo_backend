import { Router } from 'express';
import { rateLimit } from '../../../middleware/rate-limit.middleware.js';
import { sendError } from '../../../utils/response.util.js';
import { fileController, reportController, salesController, settingsController, userController } from '../controllers/admin.controller.js';
import { authController } from '../controllers/auth.controller.js';
import { categoryController, customerController, inventoryController, materialController, productController } from '../controllers/catalog.controller.js';
import { draftController, labelController, orderController, paymentController, shippingController } from '../controllers/order.controller.js';
import { adminOnly, allow, allowAll, checkIds, handle, omsAuth, omsAuthPending, omsErrorHandler, omsReady, singleFile } from '../middlewares/index.js';
import { LABEL_PERMISSIONS } from '../services/label.service.js';
import * as s from '../validators/schemas.js';
import { validate } from '../validators/validate.js';

const r = Router();
const MINUTE = 60_000;
r.use(omsReady);
r.param('id', (req, res, next) => checkIds(req, res, next));
r.param('variantId', (req, res, next) => checkIds(req, res, next));

// ─── Sign-in ─────────────────────────────────────────────────────────────────
r.post('/auth/login', rateLimit(100, 15 * MINUTE), validate('body', s.loginBody), handle(authController.login));
r.post('/auth/refresh', handle(authController.refresh));
r.post('/auth/logout', handle(authController.logout));
r.get('/auth/me', omsAuthPending, handle(authController.me));
r.post('/auth/change-password', rateLimit(30, 15 * MINUTE), omsAuthPending, validate('body', s.changePasswordBody), handle(authController.changePassword));

// ─── Everything below needs a signed-in employee ─────────────────────────────
r.use(omsAuth);

r.get('/dashboard', allow('dashboard.view'), validate('query', s.dashboardQuery), handle(reportController.dashboard));
r.get('/day-summary', adminOnly, validate('query', s.dayQuery), handle(reportController.day));
r.get('/notifications', handle(reportController.notifications));

r.get('/users/options', allow('orders.assign', 'payments.create', 'activity.view'), handle(userController.options));
r.get('/users/roles', adminOnly, handle(userController.roles));
r.put('/users/roles/:key', adminOnly, validate('body', s.rolePermissionsBody), handle(userController.setRole));
r.get('/users', adminOnly, handle(userController.list));
r.post('/users', adminOnly, validate('body', s.createUserBody), handle(userController.create));
r.patch('/users/:id', adminOnly, validate('body', s.updateUserBody), handle(userController.update));
r.post('/users/:id/reset-password', adminOnly, validate('body', s.resetPasswordBody), handle(userController.resetPassword));

r.get('/customers', allow('customers.view'), validate('query', s.customerListQuery), handle(customerController.list));
r.get('/customers/lookup', allow('customers.view'), validate('query', s.customerLookupQuery), handle(customerController.lookup));
r.post('/customers', allow('customers.manage'), validate('body', s.createCustomerBody), handle(customerController.create));
r.get('/customers/:id', allow('customers.view'), handle(customerController.get));
r.patch('/customers/:id', allow('customers.manage'), validate('body', s.updateCustomerBody), handle(customerController.update));

r.get('/categories', allow('products.view', 'orders.create', 'inventory.view'), handle(categoryController.list));
r.post('/categories', allow('products.manage'), validate('body', s.categoryBody), handle(categoryController.create));
r.patch('/categories/:id', allow('products.manage'), validate('body', s.categoryPatch), handle(categoryController.update));
r.delete('/categories/:id', allow('products.manage'), handle(categoryController.remove));

r.get('/products', allow('products.view', 'orders.create'), validate('query', s.productListQuery), handle(productController.list));
r.post('/products', allow('products.manage'), validate('body', s.createProductBody), handle(productController.create));
r.get('/products/:id', allow('products.view', 'orders.create'), handle(productController.get));
r.patch('/products/:id', allow('products.manage'), validate('body', s.updateProductBody), handle(productController.update));
r.delete('/products/:id', allow('products.manage'), handle(productController.remove));
r.post('/products/:id/variants', allow('products.manage'), validate('body', s.addVariantBody), handle(productController.addVariant));
r.patch('/products/:id/variants/:variantId', allow('products.manage'), validate('body', s.updateVariantBody), handle(productController.updateVariant));
r.delete('/products/:id/variants/:variantId', allow('products.manage'), handle(productController.removeVariant));

r.get('/inventory', allow('inventory.view'), validate('query', s.stockListQuery), handle(inventoryController.list));
r.get('/inventory/movements', allow('inventory.view'), validate('query', s.movementListQuery), handle(inventoryController.movements));
r.get('/inventory/materials', allow('inventory.view'), validate('query', s.materialListQuery), handle(materialController.list));
r.post('/inventory/materials', allow('inventory.adjust'), validate('body', s.createMaterialBody), handle(materialController.create));
r.get('/inventory/materials/movements', allow('inventory.view'), validate('query', s.materialMovementQuery), handle(materialController.movements));
r.patch('/inventory/materials/:id', allow('inventory.adjust'), validate('body', s.updateMaterialBody), handle(materialController.update));
r.post('/inventory/materials/:id/movements', allow('inventory.adjust'), validate('body', s.materialChangeBody), handle(materialController.change));
r.post('/inventory/:variantId/movements', allow('inventory.adjust'), validate('body', s.stockChangeBody), handle(inventoryController.change));

r.get('/orders', allow('orders.view'), validate('query', s.orderListQuery), handle(orderController.list));
r.post('/orders', allowAll('orders.create', 'orders.view_amounts'), validate('body', s.createOrderBody), handle(orderController.create));
// Whoever may add orders may also keep one for later.
const adds = allowAll('orders.create', 'orders.view_amounts');
r.get('/orders/same', adds, validate('query', s.sameOrderQuery), handle(draftController.same));
r.get('/order-drafts', adds, handle(draftController.list));
r.post('/order-drafts', adds, validate('body', s.draftBody), handle(draftController.create));
r.get('/order-drafts/:id', adds, handle(draftController.get));
r.put('/order-drafts/:id', adds, validate('body', s.draftBody), handle(draftController.update));
r.delete('/order-drafts/:id', adds, handle(draftController.remove));
r.get('/orders/:id', allow('orders.view'), handle(orderController.get));
r.patch('/orders/:id', allow('orders.edit'), validate('body', s.updateOrderBody), handle(orderController.update));
// Which status each employee may set is decided in order-rules.ts.
r.post('/orders/:id/status', allow('orders.view'), validate('body', s.statusBody), handle(orderController.changeStatus));
// An admin deletes. Everybody else asks, and an admin approves by deleting or refuses.
r.post('/orders/:id/delete', allow('orders.create', 'orders.edit', 'orders.cancel'), validate('body', s.deleteOrderBody), handle(orderController.remove));
r.post('/orders/:id/delete-request/refuse', adminOnly, validate('body', s.refuseDeleteBody), handle(orderController.refuseDelete));
r.delete('/orders/:id/delete-request', allow('orders.view'), handle(orderController.withdrawDelete));
r.post('/orders/:id/assign', allow('orders.assign'), validate('body', s.assignBody), handle(orderController.assign));
r.post('/orders/:id/items/:itemId/packing', allow('orders.pack', 'orders.update_status'), validate('body', s.packItemBody), handle(orderController.packItem));
r.post('/orders/:id/packing-notes', allow('orders.pack'), validate('body', s.packingNoteBody), handle(orderController.addPackingNote));
r.post('/orders/:id/inspect', allow('inventory.adjust'), validate('body', s.inspectBody), handle(orderController.inspect));

const labels = [allow('orders.view'), allow(...LABEL_PERMISSIONS)];
r.get('/labels', ...labels, handle(labelController.queue));
r.post('/labels/queue', ...labels, validate('body', s.labelQueueBody), handle(labelController.setQueued));
r.post('/labels/queue-packed', ...labels, handle(labelController.queuePacked));
r.post('/labels/printed', ...labels, validate('body', s.labelPrintedBody), handle(labelController.printed));

r.get('/payments', allow('payments.view'), validate('query', s.paymentListQuery), handle(paymentController.list));
r.post('/payments', allow('payments.create'), validate('body', s.addPaymentBody), handle(paymentController.add));
r.post('/payments/:id/reverse', allow('payments.correct'), validate('body', s.reversePaymentBody), handle(paymentController.reverse));
r.post('/payments/:id/correct', allow('payments.correct'), validate('body', s.correctPaymentBody), handle(paymentController.correct));

r.get('/shipping', allow('shipping.view'), validate('query', s.shippingListQuery), handle(shippingController.list));
r.patch('/shipping/:id', allow('shipping.update'), validate('body', s.shippingBody), handle(shippingController.update));
r.put('/shipping/:id/expense', allow('shipping.expense'), validate('body', s.expenseBody), handle(shippingController.setExpense));
r.get('/couriers', allow('shipping.view', 'reports.shipping', 'couriers.manage'), handle(shippingController.couriers));
r.post('/couriers', allow('couriers.manage'), validate('body', s.createCourierBody), handle(shippingController.createCourier));
r.patch('/couriers/:id', allow('couriers.manage'), validate('body', s.updateCourierBody), handle(shippingController.updateCourier));

r.get('/sales-persons', allow('orders.view', 'orders.create'), handle(salesController.persons));
r.post('/sales-persons', adminOnly, validate('body', s.createSalesPersonBody), handle(salesController.createPerson));
r.patch('/sales-persons/:id', adminOnly, validate('body', s.updateSalesPersonBody), handle(salesController.updatePerson));
r.get('/order-sources', allow('orders.view', 'orders.create'), handle(salesController.sources));
r.post('/order-sources', adminOnly, validate('body', s.createOrderSourceBody), handle(salesController.createSource));
r.patch('/order-sources/:id', adminOnly, validate('body', s.updateOrderSourceBody), handle(salesController.updateSource));

// Each report checks its own permission in report.service.ts.
r.get('/reports/:name', validate('query', s.reportQuery), handle(reportController.get));
r.get('/reports/:name/export', allow('reports.export'), validate('query', s.exportQuery), handle(reportController.export));

r.get('/activity-logs', allow('activity.view'), validate('query', s.activityQuery), handle(reportController.activity));
r.get('/settings', handle(settingsController.get));
r.patch('/settings', adminOnly, validate('body', s.settingsBody), handle(settingsController.update));

r.post('/files', allow('orders.create', 'orders.edit', 'products.manage'), rateLimit(120, 10 * MINUTE), singleFile, handle(fileController.upload));
r.get('/files/:id', handle(fileController.download));
r.delete('/files/:id', handle(fileController.discard));

r.use((_req, res) => {
    sendError(res, 'Route not found', null, 404);
});
r.use(omsErrorHandler);

export default r;
