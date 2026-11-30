/** Catalog (store) system constants. Single source of truth for limits, features, and lifecycle. */

export const STORE_LIMIT_KEYS = [
    'max_products',
    'max_categories',
    'max_brands',
    'max_filters',
    'max_banners',
    'max_images_per_product',
] as const;
export type StoreLimitKey = (typeof STORE_LIMIT_KEYS)[number];
export type StoreLimits = Record<StoreLimitKey, number>;

export const STORE_FEATURE_KEYS = [
    'banners',
    'popup_banner',
    'whatsapp_enquiry',
    'store_filters',
    'custom_filters',
    'offer_price',
    'multi_images',
] as const;
export type StoreFeatureKey = (typeof STORE_FEATURE_KEYS)[number];
export type StoreFeatures = Record<StoreFeatureKey, boolean>;

export const STORE_FEATURE_LABELS: Record<StoreFeatureKey, string> = {
    banners: 'Offer banners',
    popup_banner: 'Popup banner',
    whatsapp_enquiry: 'WhatsApp enquiry button',
    store_filters: 'Filters on the store page',
    custom_filters: 'Custom product filters',
    offer_price: 'Offer price',
    multi_images: 'Multiple photos per product',
};

export const EMPTY_LIMITS: StoreLimits = {
    max_products: 0,
    max_categories: 0,
    max_brands: 0,
    max_filters: 0,
    max_banners: 0,
    max_images_per_product: 1,
};

export const EMPTY_FEATURES: StoreFeatures = {
    banners: false,
    popup_banner: false,
    whatsapp_enquiry: false,
    store_filters: false,
    custom_filters: false,
    offer_price: false,
    multi_images: false,
};

/** After expiry the catalog stays public for this many days. */
export const GRACE_DAYS = 7;
/** After expiry the data is kept for this many days, then becomes eligible for purge. */
export const RETENTION_DAYS = 90;

/** Per photo size cap. Enforced here and by multer. */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** Cloudinary folder root. Later S3 key prefix is the same. */
export const STORE_MEDIA_ROOT = 'mochingo/store_images';

/** Mochingo's WhatsApp number for purchase requests (a public business contact, not a secret). */
const DEFAULT_REQUEST_WHATSAPP = '917012254579';

/**
 * WhatsApp number (digits, with country code) that receives purchase requests.
 * `STORE_REQUEST_WHATSAPP` overrides the default. A bare 10-digit number is treated as Indian (+91).
 */
export const getStoreRequestWhatsapp = (): string => {
    const digits = (process.env.STORE_REQUEST_WHATSAPP || DEFAULT_REQUEST_WHATSAPP).replace(/\D/g, '');
    return digits.length === 10 ? `91${digits}` : digits;
};

export const DAY_MS = 24 * 60 * 60 * 1000;
