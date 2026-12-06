/** Smart QR (customer-bought dynamic QR codes). Separate from the admin `DynamicQR` system. */

export const SMART_LEVELS = ['basic', 'count', 'analytics'] as const;
export type SmartLevel = (typeof SMART_LEVELS)[number];

export const LEVEL_LABELS: Record<SmartLevel, string> = {
    basic: 'Basic',
    count: 'Scan count',
    analytics: 'Analytics',
};

export const DEFAULT_TERMS = [
    { key: '7d', label: '7 days', unit: 'day' as const, value: 7, active: true },
    { key: '1m', label: '1 month', unit: 'month' as const, value: 1, active: true },
    { key: '3m', label: '3 months', unit: 'month' as const, value: 3, active: true },
    { key: '6m', label: '6 months', unit: 'month' as const, value: 6, active: true },
    { key: '1y', label: '1 year', unit: 'year' as const, value: 1, active: true },
];

export const DEFAULT_SLAB_MINIMUMS = [1, 10, 50];

export const DEFAULT_POLICY =
    'Smart QR purchases are final. We do not offer refunds. When your term ends, your QR codes stop redirecting until you renew.';

/** A customer order that has not been paid within this time can no longer be paid (prices may have changed). */
export const PENDING_ORDER_MINUTES = 30;

/** Largest order a customer can build online. Admin-created orders are not limited by this. */
export const MAX_ONLINE_QUANTITY = 10000;

export const ANALYTICS_TIMEZONE = 'Asia/Kolkata';

/**
 * The dummy payment provider lets an order be marked paid without money changing hands, so it must fail closed:
 * on only when SMART_QR_TEST_PAYMENTS=true, or (if unset) when NODE_ENV is explicitly "development".
 */
export const testPaymentsEnabled = (): boolean => {
    const flag = process.env.SMART_QR_TEST_PAYMENTS;
    if (flag !== undefined && flag !== '') return flag === 'true';
    return process.env.NODE_ENV === 'development';
};
