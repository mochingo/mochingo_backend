export const ORDER_STATUSES = [
    'order_created', 'customising', 'packing', 'packed', 'shipped', 'delivered', 'cancelled', 'returned',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const STATUS_LABELS: Record<OrderStatus, string> = {
    order_created: 'Order Created',
    customising: 'Customising',
    packing: 'Packing',
    packed: 'Packed',
    shipped: 'Shipped',
    delivered: 'Delivered',
    cancelled: 'Cancelled',
    returned: 'Returned',
};

/** The normal workflow. Anything else needs `orders.override_status`. An order picked up at the office is never shipped: it is handed over once it is packed. */
export const nextStatuses = (status: OrderStatus, isCustom: boolean, pickup = false): OrderStatus[] => {
    switch (status) {
        case 'order_created': return [isCustom ? 'customising' : 'packing', 'cancelled'];
        case 'customising': return ['packing', 'cancelled'];
        case 'packing': return ['packed', 'cancelled'];
        case 'packed': return [pickup ? 'delivered' : 'shipped', 'cancelled'];
        case 'shipped': return ['delivered', 'returned'];
        case 'delivered': return ['returned'];
        default: return [];
    }
};

/** Statuses in which the goods have left the shelf, so stock must already be deducted. */
export const STOCK_OUT_STATUSES: OrderStatus[] = ['packed', 'shipped', 'delivered'];
/** The usual limit until an admin changes it in Settings. */
export const DELAYED_AFTER_DAYS = 3;
/** Not counted as sales. */
export const VOID_STATUSES: OrderStatus[] = ['cancelled', 'returned'];

export const PAYMENT_METHODS = ['upi', 'cash', 'bank_transfer', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid', 'overpaid'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PRODUCT_TYPES = ['physical', 'digital', 'service'] as const;
/** What a customer's link opens. The QR code or NFC tag of a product is made from it. */
export const LINK_TYPES = ['instagram', 'google', 'whatsapp', 'facebook', 'youtube', 'website', 'other'] as const;
export const CUSTOMER_TYPES = ['individual', 'business'] as const;

/** ISO 4217 code → number of decimals. An order's amounts are always rounded to its own currency. */
export const CURRENCIES: Record<string, number> = {
    INR: 2, AED: 2, USD: 2, EUR: 2, GBP: 2, SAR: 2, QAR: 2, KWD: 3, OMR: 3, BHD: 3, SGD: 2, MYR: 2, AUD: 2, CAD: 2,
};
export const CURRENCY_CODES = Object.keys(CURRENCIES);

export const MOVEMENT_TYPES = [
    'initial', 'addition', 'adjustment', 'order_packed', 'pack_reverted', 'cancel_restock', 'return_restock', 'write_off',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];
/** The second row: materials that are parts of an ordered product. The same words as for products. */
export const MATERIAL_MOVEMENT_TYPES = [
    'initial', 'purchase', 'used', 'adjustment',
    'order_packed', 'pack_reverted', 'cancel_restock', 'return_restock', 'write_off',
] as const;
export type MaterialMovementType = (typeof MATERIAL_MOVEMENT_TYPES)[number];

/** Countries that have no postal codes in everyday use. */
export const NO_POSTAL_CODE = ['AE', 'QA', 'HK'];
