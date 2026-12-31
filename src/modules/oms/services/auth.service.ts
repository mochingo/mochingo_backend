import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { omsConfig } from '../config.js';
import { ALL_PERMISSIONS, type Permission } from '../constants/permissions.js';
import type { IOmsUser } from '../models/OmsUser.js';
import { roleRepository, sessionRepository, userRepository } from '../repositories/user.repository.js';
import type { Actor } from '../types/index.js';
import { OmsError, onField } from '../utils/oms-error.js';
import { activityService } from './activity.service.js';

const AUDIENCE = 'mochingo-oms';
const BCRYPT_ROUNDS = 12;
/** Two tabs can refresh at the same moment. Inside this window the previous token is still accepted. */
const ROTATION_GRACE_MS = 30_000;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const refreshExpiry = () => new Date(Date.now() + omsConfig.refreshTokenDays * 86_400_000);
/** Compared against when the email is unknown, so both cases take equally long. */
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), BCRYPT_ROUNDS);

/** Wrong passwords per email + address, in memory. Good logins are not counted. */
const failures = new Map<string, { count: number; reset: number }>();
const checkFailures = (key: string) => {
    const entry = failures.get(key);
    if (entry && entry.reset > Date.now() && entry.count >= MAX_FAILURES) {
        throw new OmsError('Too many failed attempts. Please wait 15 minutes and try again.', 429);
    }
};
const addFailure = (key: string) => {
    const now = Date.now();
    if (failures.size > 5000) for (const [k, v] of failures) if (v.reset <= now) failures.delete(k);
    const entry = failures.get(key);
    if (!entry || entry.reset <= now) failures.set(key, { count: 1, reset: now + FAILURE_WINDOW_MS });
    else entry.count++;
};

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_ROUNDS);

export const effectivePermissions = async (user: IOmsUser): Promise<Permission[]> => {
    if (user.role === 'admin') return [...ALL_PERMISSIONS];
    const role = await roleRepository.findByKey(user.role);
    const set = new Set<Permission>([...(role?.permissions ?? []), ...user.granted_permissions]);
    user.revoked_permissions.forEach((p) => set.delete(p));
    return ALL_PERMISSIONS.filter((p) => set.has(p));
};

const profile = async (user: IOmsUser) => ({
    id: String(user._id), name: user.name, email: user.email, phone: user.phone, role: user.role,
    must_change_password: user.must_change_password, permissions: await effectivePermissions(user),
});

const accessToken = (userId: string, sessionId: string) =>
    jwt.sign({ sid: sessionId }, omsConfig.jwtSecret, { subject: userId, audience: AUDIENCE, expiresIn: omsConfig.accessTokenSeconds, algorithm: 'HS256' });

interface Client { ip: string; user_agent: string }

export const authService = {
    async login(email: string, password: string, client: Client) {
        const key = `${email.toLowerCase().trim()}|${client.ip}`;
        checkFailures(key);
        const user = await userRepository.findByEmailWithPassword(email);
        const matches = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
        if (!user || !matches) {
            addFailure(key);
            if (user) await activityService.log({ id: String(user._id), name: user.name, ip: client.ip }, 'auth.login_failed', { type: 'user', id: user._id, label: user.name });
            throw new OmsError('Incorrect email or password', 401);
        }
        if (!user.is_active) throw new OmsError('This account is deactivated. Ask an admin for access.', 403);
        failures.delete(key);

        const refresh = crypto.randomBytes(48).toString('base64url');
        const session = await sessionRepository.create({
            user: user._id, token_hash: sha256(refresh), rotated_at: new Date(), expires_at: refreshExpiry(),
            ip: client.ip, user_agent: client.user_agent.slice(0, 400),
        });
        await userRepository.update(String(user._id), { last_login_at: new Date() });
        await activityService.log({ id: String(user._id), name: user.name, ip: client.ip }, 'auth.login', { type: 'user', id: user._id, label: user.name });
        return { refresh, access_token: accessToken(String(user._id), String(session._id)), user: await profile(user) };
    },

    /** Swaps the refresh token for a new one. An old token used again after the grace window means it leaked: the session ends. */
    async refresh(token: string | undefined) {
        const expired = () => new OmsError('Your session has ended. Please sign in again.', 401);
        if (!token) throw expired();
        const hash = sha256(token);
        const session = await sessionRepository.findByHash(hash);
        if (!session || session.revoked_at || session.expires_at < new Date()) throw expired();
        const user = await userRepository.findById(String(session.user));
        if (!user?.is_active) throw expired();

        let next: string | null = null;
        if (session.token_hash === hash) {
            next = crypto.randomBytes(48).toString('base64url');
            const rotated = await sessionRepository.rotate(session._id, hash, sha256(next), refreshExpiry());
            if (!rotated) next = null; // another tab rotated it a moment ago; its cookie is already in the browser
        } else if (Date.now() - session.rotated_at.getTime() > ROTATION_GRACE_MS) {
            await sessionRepository.revoke(session._id);
            throw expired();
        }
        return { refresh: next, access_token: accessToken(String(user._id), String(session._id)), user: await profile(user) };
    },

    async logout(token: string | undefined, ip: string) {
        if (!token) return;
        const session = await sessionRepository.findByHash(sha256(token));
        if (!session || session.revoked_at) return;
        await sessionRepository.revoke(session._id);
        const user = await userRepository.findById(String(session.user));
        if (user) await activityService.log({ id: String(user._id), name: user.name, ip }, 'auth.logout', { type: 'user', id: user._id, label: user.name });
    },

    /** Turns an access token into the current employee. Deactivation, logout and permission changes apply at once. */
    async authenticate(token: string, ip: string): Promise<Actor> {
        const ended = () => new OmsError('Your session has ended. Please sign in again.', 401);
        let userId: string;
        let sessionId: string;
        try {
            const claims = jwt.verify(token, omsConfig.jwtSecret, { audience: AUDIENCE, algorithms: ['HS256'] }) as jwt.JwtPayload;
            userId = String(claims.sub);
            sessionId = String(claims.sid);
        } catch {
            throw ended();
        }
        const [user, session] = await Promise.all([userRepository.findById(userId), sessionRepository.findActive(sessionId)]);
        if (!user?.is_active || !session) throw ended();
        return {
            id: userId, name: user.name, email: user.email, role: user.role, ip, session_id: sessionId,
            must_change_password: user.must_change_password, permissions: new Set(await effectivePermissions(user)),
        };
    },

    async me(actor: Actor) {
        return profile((await userRepository.findById(actor.id))!);
    },

    async changePassword(actor: Actor, current: string, next: string) {
        const user = await userRepository.findByIdWithPassword(actor.id);
        if (!user || !(await bcrypt.compare(current, user.password_hash))) throw onField('current_password', 'Your current password is not correct');
        if (current === next) throw onField('new_password', 'Choose a password you are not using now');
        await userRepository.update(actor.id, { password_hash: await hashPassword(next), must_change_password: false });
        await sessionRepository.revokeAllForUser(actor.id, actor.session_id);
        await activityService.log(actor, 'auth.password_changed', { type: 'user', id: actor.id, label: actor.name });
    },
};
