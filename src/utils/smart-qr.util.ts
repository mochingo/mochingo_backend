/** Pure helpers: money, terms, slab pricing, offers, tax and input cleaning. No database access. */
import crypto from 'crypto';
import { LEVEL_LABELS, SMART_LEVELS, SmartLevel } from '../config/smart-qr.config.js';

export class HttpError extends Error {
    constructor(message: string, public status = 400) {
        super(message);
    }
}

export type Slots = Record<SmartLevel, number>;

export interface Term {
    key: string;
    label: string;
    unit: 'day' | 'month' | 'year';
    value: number;
    active: boolean;
}

export interface PriceBook {
    slab_minimums: number[];
    prices: { min_qty: number; level: string; term_key: string; price: number }[];
}

export const money = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export const totalQty = (slots: Slots): number => SMART_LEVELS.reduce((sum, l) => sum + (slots[l] || 0), 0);

export const plainSlots = (s: any): Slots => ({
    basic: Number(s?.basic) || 0,
    count: Number(s?.count) || 0,
    analytics: Number(s?.analytics) || 0,
});

export const plainTerm = (t: any): Term => ({
    key: t.key,
    label: t.label,
    unit: t.unit,
    value: t.value,
    active: t.active !== false,
});

/** Adds a term to a date. Month/year additions clamp to the end of shorter months (31 Jan + 1 month = 28/29 Feb). */
export const addTerm = (from: Date, term: { unit: string; value: number }): Date => {
    if (term.unit === 'day') return new Date(from.getTime() + term.value * 86_400_000);
    const months = term.unit === 'year' ? term.value * 12 : term.value;
    const result = new Date(from.getTime());
    const day = result.getUTCDate();
    result.setUTCDate(1);
    result.setUTCMonth(result.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
    result.setUTCDate(Math.min(day, lastDay));
    return result;
};

/** The slab that applies to an order of `qty` codes: the highest minimum that is not above it. */
export const slabFor = (book: PriceBook, qty: number): number => {
    const sorted = [...book.slab_minimums].sort((a, b) => a - b);
    let chosen = sorted[0] ?? 1;
    for (const min of sorted) if (qty >= min) chosen = min;
    return chosen;
};

export const unitPrice = (book: PriceBook, slabMin: number, level: SmartLevel, termKey: string): number | null => {
    const cell = book.prices.find((p) => p.min_qty === slabMin && p.level === level && p.term_key === termKey);
    return cell ? cell.price : null;
};

export interface Line {
    label: string;
    level: SmartLevel | null;
    qty: number;
    unit_price: number;
    amount: number;
}

/** Price from the grid. The whole order uses the slab chosen by its total quantity. */
export const gridPrice = (book: PriceBook, slots: Slots, term: Term): { slab_min: number; lines: Line[]; total: number } => {
    const slab = slabFor(book, totalQty(slots));
    const lines: Line[] = [];
    for (const level of SMART_LEVELS) {
        const qty = slots[level];
        if (!qty) continue;
        const price = unitPrice(book, slab, level, term.key);
        if (price === null) {
            throw new HttpError(`${LEVEL_LABELS[level]} is not available for ${term.label} at this quantity yet.`);
        }
        lines.push({ label: `${LEVEL_LABELS[level]} QR · ${term.label}`, level, qty, unit_price: price, amount: money(price * qty) });
    }
    return { slab_min: slab, lines, total: money(lines.reduce((s, l) => s + l.amount, 0)) };
};

export const discountOf = (type: string, value: number, base: number, cap?: number | null): number => {
    let d = type === 'percent' ? (base * value) / 100 : value;
    if (cap !== null && cap !== undefined && cap > 0) d = Math.min(d, cap);
    return money(Math.max(0, Math.min(d, base)));
};

export interface TaxSettings {
    enabled: boolean;
    name: string;
    rate: number;
    inclusive: boolean;
}

export const applyTax = (amount: number, tax: TaxSettings | null): { taxable: number; tax: number; total: number } => {
    if (!tax || !tax.enabled || !tax.rate) return { taxable: money(amount), tax: 0, total: money(amount) };
    if (tax.inclusive) {
        const taxable = money(amount / (1 + tax.rate / 100));
        return { taxable, tax: money(amount - taxable), total: money(amount) };
    }
    const taxAmount = money((amount * tax.rate) / 100);
    return { taxable: money(amount), tax: taxAmount, total: money(amount + taxAmount) };
};

export const newSmartToken = (): string => crypto.randomBytes(6).toString('hex');

/** http(s) only, and never another Smart QR scan link (that would loop). */
export const cleanDestination = (value: unknown, frontendUrl: string): string => {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw) throw new HttpError('Enter the link your QR code should open.');
    if (raw.length > 2000) throw new HttpError('That link is too long.');
    if (/\s/.test(raw)) throw new HttpError('Links cannot contain spaces.');
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/:]+:\d+(\/|$)/.test(raw);
    let url: URL;
    try {
        url = new URL(hasScheme ? raw : `https://${raw}`);
    } catch {
        throw new HttpError('That does not look like a valid link.');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new HttpError('Only http and https links are supported.');
    if (url.username || url.password) throw new HttpError('Links with a username or password are not allowed.');
    // Judge the host as typed: "https://1111" is read by browsers as the address 0.0.4.87, which is not what anyone meant.
    const typedHost = (hasScheme ? raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '') : raw).split(/[/?#]/)[0].replace(/^.*@/, '').replace(/:\d+$/, '');
    if (!typedHost.includes('.') && typedHost.toLowerCase() !== 'localhost' && !typedHost.startsWith('[')) throw new HttpError('That does not look like a valid link.');
    const own = new URL(frontendUrl).hostname.replace(/^www\./, '');
    if (url.hostname.replace(/^www\./, '') === own && url.pathname.startsWith('/q/')) {
        throw new HttpError('A Smart QR cannot open another Smart QR link.');
    }
    return url.toString();
};

const BOT_PATTERN =
    /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|whatsapp\/|telegrambot|slackbot|discordbot|linkedinbot|twitterbot|embedly|headless|lighthouse|curl\/|wget\/|python-requests|axios\/|node-fetch|undici/i;

/** Crawlers and link-preview fetchers must not inflate scan counts. */
export const isBot = (userAgent: string | undefined): boolean => !userAgent || BOT_PATTERN.test(userAgent);

// ─── Input helpers ───────────────────────────────────────────────────────────

export const intIn = (value: unknown, min: number, max: number, label: string): number => {
    const n = Number(value);
    if (value === '' || value === null || value === undefined || !Number.isInteger(n) || n < min || n > max) {
        throw new HttpError(`${label} must be a whole number from ${min} to ${max}.`);
    }
    return n;
};

export const amountIn = (value: unknown, label: string, max = 100_000_000): number => {
    const n = Number(value);
    if (value === '' || value === null || value === undefined || !Number.isFinite(n) || n < 0 || n > max) {
        throw new HttpError(`${label} must be an amount of 0 or more.`);
    }
    return money(n);
};

export const text = (value: unknown, max: number, label: string, required = false): string => {
    const s = typeof value === 'string' ? value.trim() : '';
    if (required && !s) throw new HttpError(`${label} is required.`);
    if (s.length > max) throw new HttpError(`${label} is too long.`);
    return s;
};

export const dateOrNull = (value: unknown, label: string): Date | null => {
    if (value === null || value === undefined || value === '') return null;
    const d = new Date(String(value));
    if (Number.isNaN(d.getTime())) throw new HttpError(`${label} is not a valid date.`);
    return d;
};

export const readSlots = (value: any, max: number): Slots => {
    const slots = { basic: 0, count: 0, analytics: 0 } as Slots;
    for (const level of SMART_LEVELS) slots[level] = intIn(value?.[level] ?? 0, 0, max, `${LEVEL_LABELS[level]} quantity`);
    const qty = totalQty(slots);
    if (qty < 1) throw new HttpError('Choose at least one QR code.');
    if (qty > max) throw new HttpError(`The most you can order at once is ${max} QR codes.`);
    return slots;
};

export const readLevel = (value: unknown): SmartLevel => {
    if (typeof value === 'string' && (SMART_LEVELS as readonly string[]).includes(value)) return value as SmartLevel;
    throw new HttpError('Choose a valid QR type.');
};
