import http from 'http';
import type { AddressInfo } from 'net';
import mongoose from 'mongoose';
import app from '../app.js';
import User from '../models/User.js';
import Admin from '../models/Admin.js';
import CardProfile from '../models/CardProfile.js';
import CardTemplate from '../models/CardTemplate.js';
import CardTemplateSubscription from '../models/CardTemplateSubscription.js';
import CardSubscriptionEvent from '../models/CardSubscriptionEvent.js';
import { CardTemplateOrder, CardTemplatePayment } from '../models/CardTemplateOrder.js';
import { signToken } from '../utils/token.util.js';
import { CARD_TEMPLATES } from '../config/card-studio.config.js';
import { ensureTemplatesSeeded } from '../services/card-subscription.service.js';

export const DAY = 86_400_000;

let server: http.Server;
let baseUrl = '';

export const startTestServer = async () => {
    await mongoose.connect(process.env.MONGODB_URI as string);
    // Wait for the unique indexes (they are what stop duplicate payments) before any test runs.
    await Promise.all(
        [CardProfile, CardTemplate, CardTemplateSubscription, CardSubscriptionEvent, CardTemplateOrder, CardTemplatePayment].map((m) => m.init())
    );
    await ensureTemplatesSeeded();
    // Every premium template starts with a price so tests can buy it; tests change it where they care.
    await CardTemplate.updateMany({ key: { $in: CARD_TEMPLATES.filter((t) => t.tier === 'premium').map((t) => t.key) } }, { $set: { price: 999 } });
    await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

export const baseUrlForTests = () => baseUrl;

export const stopTestServer = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
};

let counter = 0;
export const createUser = async (name = 'Test Customer') => {
    counter++;
    const user = await User.create({ name, email: `user${counter}-${Date.now()}@example.com`, google_id: `g-${counter}-${Date.now()}` });
    const token = signToken({ id: String(user._id), email: user.email, role: 'consumer' });
    return { user, id: String(user._id), token };
};

export const createAdmin = async (role: 'super_admin' | 'admin' | 'sales_staff' = 'admin') => {
    counter++;
    const admin = await Admin.create({ name: `Admin ${counter}`, email: `admin${counter}-${Date.now()}@example.com`, password_hash: 'x', role });
    const token = signToken({ id: String(admin._id), email: admin.email, role });
    return { admin, id: String(admin._id), cookie: `mochingo_token=${token}` };
};

export const createCard = async (ownerId: string, token = `dq_${Math.random().toString(16).slice(2, 12)}`, extra: Record<string, unknown> = {}) =>
    CardProfile.create({ owner_id: ownerId, qr_token: token, name: 'Rahul Menon', role: 'Founder', mobile_number: '9876543210', ...extra });

export const setPrice = (key: string, price: number, extra: Record<string, unknown> = {}) =>
    CardTemplate.updateOne({ key }, { $set: { price, ...extra } });

/** Gives a user a subscription directly in the database (for setting up a test situation quickly). */
export const giveSubscription = (userId: string, key: string, startsOffsetDays: number, expiresOffsetDays: number, extra: Record<string, unknown> = {}) =>
    CardTemplateSubscription.create({
        user_id: userId,
        template_key: key,
        starts_at: new Date(Date.now() + startsOffsetDays * DAY),
        expires_at: new Date(Date.now() + expiresOffsetDays * DAY),
        source: 'admin_grant',
        ...extra,
    });

interface CallOptions {
    method?: string;
    body?: unknown;
    bearer?: string;
    cookie?: string;
}

export const call = async (path: string, options: CallOptions = {}) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
    if (options.cookie) headers.Cookie = options.cookie;
    const res = await fetch(`${baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    let body: any = null;
    try {
        body = await res.json();
    } catch {
        // no body
    }
    return { status: res.status, body, data: body?.data, cacheControl: res.headers.get('cache-control') };
};

/** Creates an online order and returns what the dummy checkout needs to pay it. */
export const startOrder = async (bearer: string, key: string) => {
    const res = await call(`/api/card/templates/${key}/orders`, { method: 'POST', bearer });
    return { res, orderId: res.data?.order?.id as string, signature: res.data?.checkout?.signature as string };
};

/**
 * Pretends these templates have no released design yet (every template is released today), to test the rules that
 * protect visitors from an unfinished one. Returns the undo; use it as `t.after(holdBack('olive'))`.
 */
export const holdBack = (...keys: string[]) => {
    const defs = CARD_TEMPLATES.filter((d) => keys.includes(d.key));
    const before = defs.map((d) => d.rendererReady);
    defs.forEach((d) => { d.rendererReady = false; });
    return () => defs.forEach((d, i) => { d.rendererReady = before[i]; });
};
