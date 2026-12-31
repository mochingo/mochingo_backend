import crypto from 'crypto';
import path from 'path';
import { env } from '../../config/env.js';

/**
 * OMS-only settings. Read once from the same .env as the rest of the backend.
 * The access-token key is never the raw JWT_SECRET: when OMS_JWT_SECRET is not set it is derived from it, so an OMS
 * token can never pass as an admin or consumer token (or the other way round).
 */
const derivedSecret = (): string => crypto.createHmac('sha256', env.jwtSecret).update('mochingo-oms-access-token').digest('hex');

const positive = (raw: string | undefined, fallback: number): number => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : fallback;
};

const cloudinaryConfigured = Boolean(
    process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET
);

const sameSite = (process.env.OMS_COOKIE_SAMESITE || 'lax').toLowerCase();

export const omsConfig = {
    jwtSecret: process.env.OMS_JWT_SECRET || derivedSecret(),
    accessTokenSeconds: positive(process.env.OMS_ACCESS_TOKEN_MINUTES, 15) * 60,
    refreshTokenDays: positive(process.env.OMS_REFRESH_TOKEN_DAYS, 7),
    refreshCookie: 'mochingo_oms_refresh',
    cookiePath: '/api/v1/oms/auth',
    cookieSameSite: (['lax', 'strict', 'none'].includes(sameSite) ? sameSite : 'lax') as 'lax' | 'strict' | 'none',
    isProduction: env.nodeEnv === 'production',
    storageProvider: process.env.OMS_STORAGE_PROVIDER || (cloudinaryConfigured ? 'cloudinary' : 'local'),
    uploadDir: path.resolve(process.env.OMS_UPLOAD_DIR || 'uploads/oms'),
    maxUploadBytes: positive(process.env.OMS_MAX_UPLOAD_MB, 15) * 1024 * 1024,
} as const;
