export const QR_PATTERNS = ['square', 'dotted', 'rounded', 'fluid'] as const;
export const QR_ERROR_LEVELS = ['L', 'M', 'Q', 'H'] as const;

export interface RecordFreeQrDto {
    url: string;
    pattern: (typeof QR_PATTERNS)[number];
    foreground: string;
    background: string;
    error_level: (typeof QR_ERROR_LEVELS)[number];
    size: number;
    margin: number;
}

const HEX = /^#[0-9a-f]{6}$/i;

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T, label: string): T => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
    throw new Error(`Invalid ${label}`);
};

const intInRange = (value: unknown, min: number, max: number, fallback: number, label: string): number => {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid ${label}`);
    return n;
};

const colour = (value: unknown, fallback: string, label: string): string => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value !== 'string' || !HEX.test(value)) throw new Error(`Invalid ${label}`);
    return value.toUpperCase();
};

/**
 * Validates the body of POST /api/consumer/free-qr/generations.
 * The url is stored exactly as the QR encodes it (trimmed only).
 */
export const validateRecordFreeQrDto = (data: any): RecordFreeQrDto => {
    const rawUrl = typeof data?.url === 'string' ? data.url.trim() : '';
    if (!rawUrl) throw new Error('URL is required');
    if (rawUrl.length > 2000) throw new Error('URL is too long (max 2000 characters)');
    if (/\s/.test(rawUrl)) throw new Error('URL cannot contain spaces');

    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('URL is not valid');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Only http and https URLs are supported');
    }

    return {
        url: rawUrl,
        pattern: pick(data.pattern, QR_PATTERNS, 'square', 'pattern'),
        foreground: colour(data.foreground, '#000000', 'foreground colour'),
        background: colour(data.background, '#FFFFFF', 'background colour'),
        error_level: pick(data.error_level, QR_ERROR_LEVELS, 'M', 'error level'),
        size: intInRange(data.size, 64, 4096, 1024, 'size'),
        margin: intInRange(data.margin, 0, 20, 4, 'margin'),
    };
};
