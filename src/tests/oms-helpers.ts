/** Import FIRST in every OMS test file: throwaway database, local file storage, no Cloudinary. */
import './oms-setup-env.js';
import http from 'http';
import fs from 'fs';
import type { AddressInfo } from 'net';
import mongoose from 'mongoose';
import app from '../app.js';
import { ensureOmsReady } from '../modules/oms/bootstrap.js';
import { omsConfig } from '../modules/oms/config.js';
import { OmsOrderSource, OmsSalesPerson } from '../modules/oms/models/OmsSales.js';
import OmsUser from '../modules/oms/models/OmsUser.js';
import { hashPassword } from '../modules/oms/services/auth.service.js';

const API = '/api/v1/oms';
export const PASSWORD = 'Test-password-1';
let server: http.Server;
let base = '';

export const start = async () => {
    await mongoose.connect(process.env.MONGODB_URI as string);
    await ensureOmsReady();
    await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
export const stop = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    fs.rmSync(omsConfig.uploadDir, { recursive: true, force: true });
};
export const origin = () => base;

/** Every order needs a sales person (here one who earns nothing) and a source. Tests that are not about them get these. */
let sale: Promise<{ sales_person: string; source: string }> | undefined;
const anySale = () => (sale ??= (async () => {
    const [person, source] = await Promise.all([OmsSalesPerson.create({ name: 'Any person', name_key: 'any person', incentive_percent: 0 }), OmsOrderSource.create({ name: 'Any source', name_key: 'any source' })]);
    return { sales_person: String(person._id), source: String(source._id) };
})());

export interface Reply { status: number; body: any; data: any; headers: Headers }
export const call = async (method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> => {
    const form = body instanceof FormData;
    if (method === 'POST' && path === '/orders') body = { ...(await anySale()), allow_same: true, ...(body as object) };
    const res = await fetch(`${base}${path.startsWith('/api') ? path : API + path}`, {
        method,
        headers: { ...(form ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
        body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try {
        json = JSON.parse(text);
    } catch {
        json = text;
    }
    return { status: res.status, body: json, data: json?.data, headers: res.headers };
};
/** Like call(), but fails the test with the server's message when the status is not the expected one. */
export const ok = async (method: string, path: string, token: string, body?: unknown, status = method === 'POST' ? [200, 201] : [200]) => {
    const res = await call(method, path, token, body);
    if (!status.includes(res.status)) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(res.body)}`);
    return res.data;
};

let n = 0;
export const signIn = async (role: 'admin' | 'order_manager' | 'packing_staff' | 'all_rounder', extra: Record<string, unknown> = {}) => {
    n++;
    const email = `${role}${n}@example.com`;
    const user = await OmsUser.create({ name: `${role} ${n}`, email, password_hash: await hashPassword(PASSWORD), role, ...extra });
    const res = await call('POST', '/auth/login', undefined, { email, password: PASSWORD });
    if (res.status !== 200) throw new Error(JSON.stringify(res.body));
    return { id: String(user._id), email, token: res.data.access_token as string, cookie: res.headers.get('set-cookie')!.split(';')[0] };
};

export const newCustomer = (token: string, extra: Record<string, unknown> = {}) => {
    n++;
    return ok('POST', '/customers', token, {
        name: `Customer ${n}`, whatsapp: `98765${String(43210 + n)}`, email: `c${n}@example.com`, country: 'IN', state: 'Kerala', city: 'Kochi',
        address: '12 MG Road', postal_code: '682001', type: 'individual', ...extra,
    });
};
let categoryId = '';
/** Returns the product with `variant` set to its (first) sellable variant id. */
export const newProduct = async (token: string, extra: Record<string, unknown> = {}) => {
    n++;
    categoryId ||= (await ok('POST', '/categories', token, { name: `Category ${n}` }))._id;
    const p = await ok('POST', '/products', token, {
        name: `Product ${n}`, sku: `SKU-${n}`, category: categoryId, default_price: 799, currency: 'INR', product_type: 'physical', initial_stock: 10, low_stock_threshold: 2, ...extra,
    });
    return { ...p, variant: p.variants[0]._id as string };
};
export const line = (variant: string, quantity = 1, unit_price = 100, extra: Record<string, unknown> = {}) => ({ variant, quantity, unit_price, ...extra });
export const newOrder = async (token: string, items: unknown[], extra: Record<string, unknown> = {}) =>
    ok('POST', '/orders', token, { customer: (extra.customer as string) ?? (await newCustomer(token))._id, currency: 'INR', items, ...extra });
export const move = (token: string, id: string, status: string, extra: Record<string, unknown> = {}) => call('POST', `/orders/${id}/status`, token, { status, ...extra });
export const mustMove = (token: string, id: string, status: string, extra: Record<string, unknown> = {}) => ok('POST', `/orders/${id}/status`, token, { status, ...extra });
export const stockOf = async (token: string, productId: string, variant?: string) => {
    const p = await ok('GET', `/products/${productId}`, token);
    return (variant ? p.variants.find((v: any) => v._id === variant) : p.variants[0]).stock as number;
};
