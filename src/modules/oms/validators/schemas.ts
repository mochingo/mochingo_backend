import Joi from 'joi';
import { ALL_PERMISSIONS, ROLE_KEYS } from '../constants/permissions.js';
import { CUSTOMER_TYPES, LINK_TYPES, MATERIAL_MOVEMENT_TYPES, MOVEMENT_TYPES, ORDER_STATUSES, PAYMENT_METHODS, PAYMENT_STATUSES, PRODUCT_TYPES } from '../constants/order.constants.js';
import { amount, currency, dates, day, link, objectId, paging, text } from './validate.js';

const password = () => Joi.string().min(10).max(72).pattern(/[A-Za-z]/).pattern(/\d/).messages({
    'string.min': 'The password must have at least 10 characters',
    'string.pattern.base': 'The password must contain letters and numbers',
});
const reason = () => Joi.string().trim().min(3).max(500);
const flag = () => Joi.boolean();
const permissions = () => Joi.array().items(Joi.string().valid(...ALL_PERMISSIONS)).unique();
/** Something must be sent on a PATCH. */
const patch = (keys: Joi.SchemaMap) => Joi.object(keys).min(1).messages({ 'object.min': 'Nothing to update' });

// ---- auth and employees
export const loginBody = Joi.object({ email: Joi.string().trim().max(200).required(), password: Joi.string().max(200).required() });
export const changePasswordBody = Joi.object({ current_password: Joi.string().max(200).required(), new_password: password().required() });
export const createUserBody = Joi.object({
    name: Joi.string().trim().min(2).max(120).required(),
    email: Joi.string().trim().email({ tlds: { allow: false } }).max(200).required(),
    phone: text(30).default(''),
    role: Joi.string().valid(...ROLE_KEYS).required(),
    password: password().required(),
    granted_permissions: permissions(),
    revoked_permissions: permissions(),
});
export const updateUserBody = patch({
    name: Joi.string().trim().min(2).max(120),
    email: Joi.string().trim().email({ tlds: { allow: false } }).max(200),
    phone: text(30),
    role: Joi.string().valid(...ROLE_KEYS),
    is_active: flag(),
    granted_permissions: permissions(),
    revoked_permissions: permissions(),
});
export const resetPasswordBody = Joi.object({ password: password().required() });
export const rolePermissionsBody = Joi.object({ permissions: permissions().required() });

// ---- customers
const addressKeys = {
    country: Joi.string().trim().uppercase().length(2),
    state: Joi.string().trim().max(120),
    city: Joi.string().trim().max(120),
    address: Joi.string().trim().max(600),
    postal_code: text(20),
};
const required = (keys: Record<string, Joi.Schema>, optional: string[] = []) =>
    Object.fromEntries(Object.entries(keys).map(([k, s]) => [k, optional.includes(k) ? s : s.required()]));
export const addressBody = Joi.object(required(addressKeys, ['postal_code']));
const customerKeys = {
    name: Joi.string().trim().min(2).max(160),
    whatsapp: Joi.string().trim().max(30),
    email: Joi.string().trim().email({ tlds: { allow: false } }).max(200).allow(''),
    type: Joi.string().valid(...CUSTOMER_TYPES),
    business_name: text(160),
    business_category: text(120),
    notes: text(2000),
    ...addressKeys,
    /** Null = the same as the address. */
    shipping_address: addressBody.allow(null),
};
const ADDRESS_LINES = ['state', 'city', 'address'] as const;
export const createCustomerBody = Joi.object({
    ...required(customerKeys, ['email', 'business_name', 'business_category', 'notes', 'postal_code', 'shipping_address']),
    /** Picks up at the office, so the address may stay empty. */
    no_address: flag(),
    ...Object.fromEntries(ADDRESS_LINES.map((k) => [k, Joi.when('no_address', { is: true, then: addressKeys[k].allow(''), otherwise: addressKeys[k].required() })])),
});
/** Empty address lines are only accepted by the service for a customer who has no address yet. */
export const updateCustomerBody = patch({ ...customerKeys, ...Object.fromEntries(ADDRESS_LINES.map((k) => [k, addressKeys[k].allow('')])) });
export const customerListQuery = Joi.object({ ...paging, type: Joi.string().valid(...CUSTOMER_TYPES), country: Joi.string().uppercase().length(2) });
export const customerLookupQuery = Joi.object({ whatsapp: Joi.string().trim().max(30).required() });

// ---- catalogue
export const categoryBody = Joi.object({ name: Joi.string().trim().min(2).max(80).required(), description: text(500), is_active: flag() });
export const categoryPatch = patch({ name: Joi.string().trim().min(2).max(80), description: text(500), is_active: flag() });
/** Empty means: make one on create, keep the present one on update. */
const sku = () => Joi.string().trim().uppercase().max(60).allow('').pattern(/^[A-Z0-9][A-Z0-9._/-]*$/).messages({ 'string.pattern.base': 'SKU may use letters, numbers and - _ . / only' });
const stock = () => Joi.number().integer().min(0).max(10_000_000);
const attributes = () =>
    Joi.array().max(10).items(Joi.object({ name: Joi.string().trim().max(60).required(), value: Joi.string().trim().max(120).required() }))
        .unique((a, b) => a.name.toLowerCase() === b.name.toLowerCase());
const variantKeys = {
    sku: sku(),
    attributes: attributes(),
    price: amount().allow(null),
    low_stock_threshold: stock(),
    is_active: flag(),
};
const pieces = () => Joi.number().integer().min(1).max(10_000_000);
/** Raw materials that went into the pieces being added. Nothing is deducted unless it is listed here. */
const materialsUsed = () => Joi.array().max(100).items(Joi.object({ material: objectId().required(), quantity: pieces().required() })).unique('material');
export const createVariantBody = Joi.object({ ...variantKeys, attributes: attributes().min(1).required(), initial_stock: stock().default(0) });
export const addVariantBody = createVariantBody.keys({ materials_used: materialsUsed() });
export const updateVariantBody = patch(variantKeys);
/** Made while packing: how many of which raw material or product go into one. Empty = it has its own stock. */
const parts = () => Joi.array().max(50).items(Joi.object({ material: objectId(), variant: objectId(), quantity: pieces().required() }).xor('material', 'variant'))
    .unique((a, b) => (a.material ?? a.variant) === (b.material ?? b.variant));
const productKeys = {
    name: Joi.string().trim().min(2).max(160),
    sku: sku(),
    category: objectId(),
    description: text(4000),
    images: Joi.array().max(8).items(objectId()).unique(),
    default_price: amount(),
    currency: currency(),
    product_type: Joi.string().valid(...PRODUCT_TYPES),
    is_active: flag(),
    is_favourite: flag(),
    track_stock: flag(),
    parts: parts(),
    low_stock_threshold: stock(),
};
export const createProductBody = Joi.object({
    ...required(productKeys, ['sku', 'description', 'images', 'is_active', 'is_favourite', 'track_stock', 'parts', 'low_stock_threshold']),
    initial_stock: stock().default(0),
    variants: Joi.array().max(100).items(createVariantBody).default([]),
    materials_used: materialsUsed(),
});
export const updateProductBody = patch(productKeys);
export const productListQuery = Joi.object({ ...paging, category: objectId(), active: flag(), favourite: flag(), product_type: Joi.string().valid(...PRODUCT_TYPES) });

// ---- orders
const customisation = () =>
    Joi.object({
        required: flag().default(false),
        type: text(120), customer_text: text(500), logo_info: text(1000),
        qr_url: link(), instagram_url: link(), google_review_url: link(),
        design_instructions: text(4000), reference_info: text(2000), notes: text(2000),
    });
const orderItems = () =>
    Joi.array().min(1).max(100).items(
        Joi.object({
            /** Sent when editing, so a line keeps its identity and files. */
            _id: objectId(),
            variant: objectId().required(),
            quantity: Joi.number().integer().min(1).max(1_000_000).required(),
            unit_price: amount().required(),
            customisation: customisation().default({ required: false }),
            links: Joi.array().max(20).items(Joi.object({ type: Joi.string().valid(...LINK_TYPES).required(), url: link().invalid('').required() })).default([]),
            files: Joi.array().max(20).items(objectId()).unique().default([]),
        })
    ).messages({ 'array.min': 'Add at least one product' });
const paymentKeys = {
    amount: Joi.number().greater(0).max(1_000_000_000).messages({ 'number.greater': 'The payment amount must be more than zero' }),
    method: Joi.string().valid(...PAYMENT_METHODS),
    paid_at: day(),
    reference: text(160),
    notes: text(1000),
    received_by: objectId(),
};
const newPayment = Joi.object(required(paymentKeys, ['paid_at', 'reference', 'notes', 'received_by']));
const requestId = () => Joi.string().trim().min(8).max(80);
/** Every new order needs both, and neither can be taken off again. Orders from before that may still have none. */
const chosen = (message: string) => objectId().messages({ 'any.required': message, 'string.base': message, 'string.empty': message });
const salesKeys = { sales_person: chosen('Choose the sales person'), source: chosen('Choose the order source') };
export const createOrderBody = Joi.object({
    request_id: requestId(),
    /** The unfinished order this one comes from. It is gone afterwards. */
    draft: objectId(),
    /** The employee has seen that the same order seems to exist. */
    allow_same: flag().default(false),
    customer: objectId().required(),
    /** The customer collects it at the office. No address is needed then. */
    pickup: flag().default(false),
    delivery_address: addressBody,
    order_date: day(),
    is_custom: flag().default(false),
    currency: currency().required(),
    items: orderItems().required(),
    final_product_amount: amount().allow(null),
    shipping_charged: amount().default(0),
    payments: Joi.array().max(20).items(newPayment).default([]),
    internal_notes: text(4000).default(''),
    assigned_to: objectId().allow(null),
    ...required(salesKeys),
});
const idList = () => Joi.array().max(500).items(objectId()).unique().default([]);
/** Nothing has to be complete here. Only the size is limited; what is inside is checked when it becomes an order. */
export const draftBody = Joi.object({
    request_id: requestId(),
    name: text(160).default(''),
    whatsapp: text(30).default(''),
    customer: objectId().allow(null).default(null),
    variants: idList(),
    files: idList(),
    form: Joi.object().unknown(true).required().custom((v, h) => (JSON.stringify(v).length > 500_000 ? h.error('any.invalid') : v)),
});
export const sameOrderQuery = Joi.object({
    customer: objectId(),
    whatsapp: text(30),
    draft: objectId(),
    variants: Joi.string().allow('').max(3000).default('').custom((v: string, h) => {
        const ids = v.split(',').filter(Boolean);
        return ids.every((id) => /^[a-f\d]{24}$/i.test(id)) ? ids : h.error('any.invalid');
    }),
});
export const dayQuery = Joi.object({ date: day() });
export const updateOrderBody = patch({
    pickup: flag(),
    delivery_address: addressBody,
    order_date: day(),
    is_custom: flag(),
    items: orderItems(),
    final_product_amount: amount().allow(null),
    shipping_charged: amount(),
    internal_notes: text(4000),
    ...salesKeys,
});
const listOf = (values: readonly string[]) =>
    Joi.string().custom((v: string, h) => {
        const parts = v.split(',').filter(Boolean);
        return parts.every((p) => values.includes(p)) ? parts : h.error('any.invalid');
    });
export const orderListQuery = Joi.object({
    ...paging, ...dates,
    status: listOf(ORDER_STATUSES),
    queue: Joi.string().valid('to_customise', 'to_pack', 'waiting_stock', 'to_ship', 'to_pickup', 'to_delete', 'open', 'to_inspect', 'delayed'),
    payment_status: listOf(PAYMENT_STATUSES),
    pickup: flag(),
    is_custom: flag(),
    currency: currency(),
    customer: objectId(),
    assigned_to: Joi.alternatives(Joi.string().valid('me', 'none'), objectId()),
    sales_person: Joi.alternatives(Joi.string().valid('none'), objectId()),
    source: Joi.alternatives(Joi.string().valid('none'), objectId()),
});
const shippingKeys = {
    courier: objectId(),
    tracking_id: text(120),
    tracking_url: link(),
    shipped_at: day(),
    expected_delivery_at: day().allow(null),
    delivered_at: day(),
    notes: text(2000),
};
export const statusBody = Joi.object({
    status: Joi.string().valid(...ORDER_STATUSES).required(),
    remarks: text(1000).default(''),
    override: flag().default(false),
    allow_oversell: flag().default(false),
    /** Cancelling a packed order: true = goods are fine and go back on the shelf now, false = inspect them first. */
    restock: flag(),
    /** Packing an order with products marked as out of stock: true = they are in the parcel after all. */
    missing_packed: flag().default(false),
    /** What the courier charged is asked with the shipment. Later changes go through `/shipping/:id/expense`. */
    shipping: Joi.object({ ...shippingKeys, actual_expense: amount() }),
});
export const assignBody = Joi.object({ user: objectId().allow(null).required() });
/** `packed` is only for a product that is partly out of stock: how many pieces are in the parcel. */
export const packItemBody = Joi.object({
    state: Joi.string().valid('open', 'packed', 'out_of_stock').required(),
    packed: stock().default(0),
});
export const packingNoteBody = Joi.object({ text: Joi.string().trim().min(1).max(1000).required() });
export const deleteOrderBody = Joi.object({ reason: text(500).default(''), /** Needed when the goods are out of stock already: true = put them back. */ restock: flag() });
export const refuseDeleteBody = Joi.object({ note: text(500).default('') });
export const inspectBody = Joi.object({
    lines: Joi.array().min(1).items(Joi.object({ variant: objectId().required(), restock: stock().required() })).unique('variant').required(),
    notes: text(400).default(''),
});

// ---- address labels
const labelOrders = () => Joi.array().min(1).max(200).items(objectId()).unique().required();
export const labelQueueBody = Joi.object({ orders: labelOrders(), queued: flag().required() });
export const labelPrintedBody = Joi.object({ orders: labelOrders() });

// ---- payments
export const addPaymentBody = newPayment.keys({ order: objectId().required(), request_id: requestId() });
export const reversePaymentBody = Joi.object({ reason: reason().required() });
export const correctPaymentBody = Joi.object({ ...paymentKeys, reason: reason().required() });
export const paymentListQuery = Joi.object({
    ...paging, ...dates,
    method: Joi.string().valid(...PAYMENT_METHODS),
    status: Joi.string().valid('successful', 'reversed'),
    currency: currency(),
});

// ---- shipping
export const shippingBody = patch(shippingKeys);
export const expenseBody = Joi.object({ actual_expense: amount().required() });
export const shippingListQuery = Joi.object({
    ...paging, ...dates,
    status: listOf(ORDER_STATUSES),
    courier: objectId(),
    missing_expense: flag(),
});
const courierKeys = {
    name: Joi.string().trim().min(2).max(120),
    tracking_url_template: text(1000).pattern(/^https?:\/\/.*\{tracking_id\}/).messages({
        'string.pattern.base': 'The tracking link must start with https:// and contain {tracking_id}',
    }),
    contact: text(200),
    is_active: flag(),
};
export const createCourierBody = Joi.object({ ...courierKeys, name: courierKeys.name.required() });
export const updateCourierBody = patch(courierKeys);

// ---- sales persons and order sources
const sourceKeys = { name: Joi.string().trim().min(2).max(120), is_active: flag() };
const salesPersonKeys = { ...sourceKeys, incentive_percent: Joi.number().min(0).max(100).precision(2) };
export const createOrderSourceBody = Joi.object(required(sourceKeys, ['is_active']));
export const updateOrderSourceBody = patch(sourceKeys);
export const createSalesPersonBody = Joi.object(required(salesPersonKeys, ['is_active']));
export const updateSalesPersonBody = patch(salesPersonKeys);

// ---- inventory
export const stockChangeBody = Joi.object({
    type: Joi.string().valid('initial', 'addition', 'adjustment').required(),
    /** Pieces to add (initial, addition), or the signed difference (adjustment). */
    quantity: Joi.number().integer().invalid(0).min(-10_000_000).max(10_000_000),
    /** Adjustment only: the number actually counted on the shelf. */
    counted_stock: stock(),
    reason: Joi.string().trim().max(500).allow('').default(''),
    request_id: requestId(),
    materials_used: Joi.when('type', { is: 'addition', then: materialsUsed(), otherwise: Joi.forbidden() }),
}).xor('quantity', 'counted_stock');
export const stockListQuery = Joi.object({ ...paging, category: objectId(), low: flag() });
const materialKeys = { name: Joi.string().trim().min(2).max(120), unit: Joi.string().trim().min(1).max(20), low_stock_threshold: stock() };
/** Whatever is bought has a vendor and a price: `cost` is what was paid for all of it, in the default currency. */
const bought = (ref: string, is: Joi.Schema) => ({
    supplier: Joi.string().trim().min(2).max(160).when(ref, { is, then: Joi.required(), otherwise: Joi.forbidden() }),
    cost: amount().when(ref, { is, then: Joi.required(), otherwise: Joi.forbidden() }),
});
export const createMaterialBody = Joi.object({
    ...required(materialKeys, ['unit', 'low_stock_threshold']), initial_stock: stock(), ...bought('initial_stock', Joi.number().greater(0).required()),
});
export const updateMaterialBody = patch({ ...materialKeys, is_active: flag() });
export const materialChangeBody = Joi.object({
    type: Joi.string().valid('purchase', 'used', 'adjustment').required(),
    quantity: pieces().when('type', { is: 'adjustment', then: Joi.forbidden(), otherwise: Joi.required() }),
    /** The number actually counted. */
    counted_stock: stock().when('type', { is: 'adjustment', then: Joi.required(), otherwise: Joi.forbidden() }),
    ...bought('type', Joi.valid('purchase').required()),
    reason: Joi.when('type', { is: 'purchase', then: text(500).default(''), otherwise: reason().required() }),
    request_id: requestId().required(),
});
export const materialListQuery = Joi.object({ ...paging, low: flag(), inactive: flag() });
export const materialMovementQuery = Joi.object({ ...paging, ...dates, type: Joi.string().valid(...MATERIAL_MOVEMENT_TYPES), material: objectId() });
export const movementListQuery = Joi.object({ ...paging, ...dates, type: Joi.string().valid(...MOVEMENT_TYPES), variant: objectId(), product: objectId() });

// ---- reporting, logs, settings
export const dashboardQuery = Joi.object(dates);
const reportKeys = { ...paging, ...dates, currency: currency(), consolidate_to: currency() };
export const reportQuery = Joi.object({
    ...reportKeys, status: listOf(ORDER_STATUSES), payment_status: listOf(PAYMENT_STATUSES), is_custom: flag(), courier: objectId(),
});
export const exportQuery = reportQuery.keys({ format: Joi.string().valid('csv', 'xlsx').default('csv') });
export const activityQuery = Joi.object({ ...paging, ...dates, employee: objectId(), action: Joi.string().max(60), entity_type: Joi.string().max(40), entity_id: Joi.string().max(60) });
export const settingsBody = patch({
    business_name: Joi.string().trim().min(1).max(120),
    timezone: Joi.string().custom((v: string, h) => {
        try {
            new Intl.DateTimeFormat('en', { timeZone: v });
            return v;
        } catch {
            return h.error('any.invalid');
        }
    }),
    default_currency: currency(),
    currencies: Joi.array().min(1).items(currency()).unique(),
    allow_overpayment: flag(),
    default_low_stock_threshold: stock(),
    delayed_after_days: Joi.number().integer().min(0).max(60),
    sender_address: text(300),
    sender_phone: text(40),
    conversion_rates: Joi.array().max(200).items(
        Joi.object({
            from: currency().required(), to: currency().required().invalid(Joi.ref('from')),
            rate: Joi.number().greater(0).required(), as_of: Joi.date().iso().required(), source: Joi.string().trim().min(2).max(200).required(),
        })
    ).unique((a, b) => a.from === b.from && a.to === b.to),
});
