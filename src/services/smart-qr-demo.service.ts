/**
 * "Try Smart QR" for visitors who have not bought anything: a short-lived code whose destination can be
 * changed again and again. Deliberately NOT stored in the database: demos live in this process's memory with a
 * time-to-live (DEMO_MINUTES). Expired demos are swept out every minute and whenever a new one is made, an
 * ended demo is deleted at once, and everything disappears on restart. (With more than one server instance
 * they would need a shared cache with a TTL, such as Redis.)
 */
import crypto from 'crypto';
import { env } from '../config/env.js';
import { HttpError, cleanDestination, isBot } from '../utils/smart-qr.util.js';

export const DEMO_MINUTES = 10;
const MAX_DEMOS = 2000;
export const DEMO_TOKEN = /^demo-[a-f0-9]{16}$/;

interface Demo {
    /** Only the person who created the demo has this; someone who merely scans the code cannot change it. */
    editKey: string;
    destination: string;
    expiresAt: number;
    ended: boolean;
    scans: number;
    changes: number;
}

const demos = new Map<string, Demo>();

const purge = () => {
    const now = Date.now();
    for (const [token, demo] of demos) if (demo.expiresAt <= now) demos.delete(token);
};
// Frees memory even when nobody creates new demos. unref: never keeps the process alive on its own.
setInterval(purge, 60_000).unref();

const view = (token: string, demo: Demo) => ({
    token,
    scan_url: `${env.frontendUrl}/q/${token}`,
    destination_url: demo.destination,
    scans: demo.scans,
    changes: demo.changes,
    active: !demo.ended && demo.expiresAt > Date.now(),
    /** Seconds left; sent instead of a time so the visitor's clock does not matter. */
    expires_in: demo.ended ? 0 : Math.max(0, Math.ceil((demo.expiresAt - Date.now()) / 1000)),
});

export const createDemo = (destinationInput: unknown) => {
    const destination = cleanDestination(destinationInput, env.frontendUrl);
    purge();
    if (demos.size >= MAX_DEMOS) throw new HttpError('The demo is busy right now. Please try again in a few minutes.', 503);
    const token = `demo-${crypto.randomBytes(8).toString('hex')}`;
    const demo: Demo = {
        editKey: crypto.randomBytes(24).toString('hex'),
        destination,
        expiresAt: Date.now() + DEMO_MINUTES * 60_000,
        ended: false,
        scans: 0,
        changes: 0,
    };
    demos.set(token, demo);
    return { ...view(token, demo), edit_key: demo.editKey };
};

const owned = (token: string, editKey: unknown): Demo => {
    const demo = demos.get(token);
    const given = Buffer.from(typeof editKey === 'string' ? editKey : '');
    if (!demo || given.length !== demo.editKey.length || !crypto.timingSafeEqual(given, Buffer.from(demo.editKey))) {
        throw new HttpError('This demo has ended.', 404);
    }
    return demo;
};

export const demoStatus = (token: string, editKey: unknown) => view(token, owned(token, editKey));

export const changeDemo = (token: string, editKey: unknown, destinationInput: unknown) => {
    const demo = owned(token, editKey);
    if (demo.ended || demo.expiresAt <= Date.now()) throw new HttpError('This demo has ended.', 410);
    const destination = cleanDestination(destinationInput, env.frontendUrl);
    if (destination !== demo.destination) {
        demo.destination = destination;
        demo.changes += 1;
    }
    return view(token, demo);
};

/**
 * Switches the demo off and removes it from memory straight away. A scan of a removed (or expired) demo
 * says "demo ended", exactly like an unknown one, so nothing needs to be kept.
 */
export const endDemo = (token: string, editKey: unknown) => {
    const demo = owned(token, editKey);
    demo.ended = true;
    demos.delete(token);
    return view(token, demo);
};

export const resolveDemo = (token: string, userAgent: string | undefined): { state: 'ok'; url: string } | { state: 'ended' } => {
    const demo = DEMO_TOKEN.test(token) ? demos.get(token) : undefined;
    if (!demo || demo.ended || demo.expiresAt <= Date.now()) return { state: 'ended' };
    if (!isBot(userAgent)) demo.scans += 1;
    return { state: 'ok', url: demo.destination };
};
