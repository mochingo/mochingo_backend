import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import User from '../models/User.js';
import DynamicQR from '../models/DynamicQR.js';
import { sendSuccess, sendError } from '../utils/response.util.js';
import { env } from '../config/env.js';

const getFrontendBase = (): string => {
    const raw = String(env.frontendUrl || 'https://www.mochingo.com').trim();
    try {
        const p = new URL(raw);
        return `${p.protocol}//${p.host}`;
    } catch {
        return 'https://www.mochingo.com';
    }
};

// ─── Segment filters ─────────────────────────────────────────────────────────
// A user "used" the free QR generator if they signed in through it (login source 'free_qr')
// or generated at least one free QR (generating always requires being signed in).

const NO_FREE_QR_GENERATED = { free_qr_generation_count: { $not: { $gt: 0 } } }; // 0 or field missing

const FREE_QR_USER_QUERY = {
    $or: [{ login_sources: 'free_qr' }, { free_qr_generation_count: { $gt: 0 } }],
};

type UserFilter =
    | 'all'
    | 'free_qr'            // used the free QR generator at all
    | 'free_qr_login'      // signed in through the free QR generator
    | 'free_qr_generated'  // generated at least one free QR
    | 'free_qr_idle'       // signed in through it but never generated
    | 'no_free_qr'         // never used it
    | 'has_qr';            // has dynamic QRs assigned to them

const USER_FILTERS: UserFilter[] = ['all', 'free_qr', 'free_qr_login', 'free_qr_generated', 'free_qr_idle', 'no_free_qr', 'has_qr'];

const segmentQuery = (filter: UserFilter, qrOwnerIds: mongoose.Types.ObjectId[]): Record<string, any> | null => {
    switch (filter) {
        case 'free_qr': return FREE_QR_USER_QUERY;
        case 'free_qr_login': return { login_sources: 'free_qr' };
        case 'free_qr_generated': return { free_qr_generation_count: { $gt: 0 } };
        case 'free_qr_idle': return { login_sources: 'free_qr', ...NO_FREE_QR_GENERATED };
        case 'no_free_qr': return { login_sources: { $ne: 'free_qr' }, ...NO_FREE_QR_GENERATED };
        case 'has_qr': return { _id: { $in: qrOwnerIds } };
        default: return null;
    }
};

// ─── Sorting ─────────────────────────────────────────────────────────────────

type SortKey = 'newest' | 'oldest' | 'name_asc' | 'name_desc' | 'free_qr_desc' | 'free_qr_asc' | 'free_qr_recent';

const SORTS: Record<SortKey, Record<string, 1 | -1>> = {
    newest: { created_at: -1 },
    oldest: { created_at: 1 },
    name_asc: { name: 1, created_at: -1 },
    name_desc: { name: -1, created_at: -1 },
    free_qr_desc: { free_qr_generation_count: -1, created_at: -1 },
    free_qr_asc: { free_qr_generation_count: 1, created_at: -1 },
    free_qr_recent: { free_qr_last_generated_at: -1, created_at: -1 },
};

// ─── Joined-date range ───────────────────────────────────────────────────────

const joinedSince = (joined: string): Date | null => {
    const days: Record<string, number> = { '7d': 7, '30d': 30, '90d': 90 };
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    if (joined === 'today') return start;
    if (days[joined]) return new Date(start.getTime() - (days[joined] - 1) * 24 * 60 * 60 * 1000);
    return null;
};

// ─── List Users (with QR counts) ─────────────────────────────────────────────
// Query params: page, limit, search, filter (see UserFilter), sort (see SortKey), joined=all|today|7d|30d|90d

export const listUsers = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const page = Math.max(1, parseInt(String(req.query.page || '1'), 10));
        const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '50'), 10)));
        const search = String(req.query.search || '').trim();
        const rawFilter = String(req.query.filter || 'all') as UserFilter;
        const filter: UserFilter = USER_FILTERS.includes(rawFilter) ? rawFilter : 'all';
        const rawSort = String(req.query.sort || '') as SortKey;
        const sortKey: SortKey = rawSort in SORTS ? rawSort : filter.startsWith('free_qr') ? 'free_qr_recent' : 'newest';
        const since = joinedSince(String(req.query.joined || 'all'));
        const skip = (page - 1) * limit;

        // Users that own at least one dynamic QR (used by the "has QR codes" segment and its count).
        const qrOwnerIds: mongoose.Types.ObjectId[] = await DynamicQR.distinct('owner_id', { owner_id: { $ne: null } });

        const conditions: Record<string, any>[] = [];
        if (search) {
            const safeRegex = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            conditions.push({
                $or: [
                    { name: { $regex: safeRegex, $options: 'i' } },
                    { email: { $regex: safeRegex, $options: 'i' } },
                    { mobile_number: { $regex: safeRegex, $options: 'i' } },
                    { place: { $regex: safeRegex, $options: 'i' } },
                    { business: { $regex: safeRegex, $options: 'i' } },
                ],
            });
        }
        const segment = segmentQuery(filter, qrOwnerIds);
        if (segment) conditions.push(segment);
        if (since) conditions.push({ created_at: { $gte: since } });
        const query: Record<string, any> = conditions.length ? { $and: conditions } : {};

        const findQuery = User.find(query)
            .select('name email mobile_number place business profile_picture created_at updated_at signup_source login_sources free_qr_generation_count free_qr_last_generated_at')
            .sort(SORTS[sortKey])
            .skip(skip)
            .limit(limit);
        // Case-insensitive A–Z ordering for names.
        if (sortKey === 'name_asc' || sortKey === 'name_desc') findQuery.collation({ locale: 'en', strength: 2 });

        const countFor = (f: UserFilter) => {
            const seg = segmentQuery(f, qrOwnerIds);
            return User.countDocuments(seg ?? {});
        };

        const [users, total, ...chipCounts] = await Promise.all([
            findQuery.lean(),
            User.countDocuments(query),
            ...USER_FILTERS.map(countFor),
        ]);
        // Totals for the filter chips (not affected by the search box, date range or the active filter).
        const counts = Object.fromEntries(USER_FILTERS.map((f, i) => [f, chipCounts[i]])) as Record<UserFilter, number>;

        if (!users.length) {
            sendSuccess(res, { users: [], total, page, limit, total_pages: Math.ceil(total / limit), counts });
            return;
        }

        // Get QR counts per user in one aggregation
        const userIds = users.map(u => new mongoose.Types.ObjectId(String(u._id)));
        const qrCounts: { _id: mongoose.Types.ObjectId; qr_count: number }[] = await DynamicQR.aggregate([
            { $match: { owner_id: { $in: userIds } } },
            {
                $group: {
                    _id: '$owner_id',
                    qr_count: { $sum: 1 },
                },
            },
        ]);
        const countMap = new Map(qrCounts.map(c => [String(c._id), c]));

        const mapped = users.map((u) => {
            const counts = countMap.get(String(u._id));
            return {
                id: String(u._id),
                name: u.name,
                email: u.email,
                mobile_number: u.mobile_number || null,
                place: u.place || null,
                business: u.business || null,
                profile_picture: u.profile_picture || null,
                qr_count: counts?.qr_count ?? 0,
                signup_source: u.signup_source || null,
                login_sources: u.login_sources ?? [],
                signed_in_via_free_qr: (u.login_sources ?? []).includes('free_qr'),
                free_qr_count: u.free_qr_generation_count ?? 0,
                free_qr_last_generated_at: u.free_qr_last_generated_at
                    ? new Date(u.free_qr_last_generated_at).toISOString()
                    : null,
                created_at: new Date(u.created_at).toISOString(),
                updated_at: new Date(u.updated_at).toISOString(),
            };
        });

        sendSuccess(res, {
            users: mapped,
            total,
            page,
            limit,
            total_pages: Math.ceil(total / limit),
            counts,
        });
    } catch (error) {
        sendError(res, (error as Error).message, null, 500);
    }
};

// ─── Get Single User + Their QRs ─────────────────────────────────────────────

export const getUserDetails = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
        const { userId } = req.params;
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            sendError(res, 'Invalid user ID', null, 400);
            return;
        }

        const user = await User.findById(userId)
            .select('name email mobile_number place business profile_picture created_at updated_at signup_source login_sources free_qr_generation_count free_qr_last_generated_at')
            .lean();

        if (!user) {
            sendError(res, 'User not found', null, 404);
            return;
        }

        const base = getFrontendBase();
        const qrs = await DynamicQR.find({ owner_id: new mongoose.Types.ObjectId(userId) })
            .select('token label status manual_redirect_url assigned_at created_at batch_label')
            .sort({ assigned_at: -1 })
            .lean();

        const mappedQRs = qrs.map(q => ({
            id: String(q._id),
            token: q.token,
            label: q.label,
            batch_label: q.batch_label || null,
            status: q.status,
            manual_redirect_url: q.manual_redirect_url || null,
            qr_url: `${base}/dq/${encodeURIComponent(q.token)}`,
            assigned_at: q.assigned_at ? new Date(q.assigned_at).toISOString() : null,
        }));

        sendSuccess(res, {
            user: {
                id: String(user._id),
                name: user.name,
                email: user.email,
                mobile_number: user.mobile_number || null,
                place: user.place || null,
                business: user.business || null,
                profile_picture: user.profile_picture || null,
                signup_source: user.signup_source || null,
                login_sources: user.login_sources ?? [],
                signed_in_via_free_qr: (user.login_sources ?? []).includes('free_qr'),
                free_qr_count: user.free_qr_generation_count ?? 0,
                free_qr_last_generated_at: user.free_qr_last_generated_at
                    ? new Date(user.free_qr_last_generated_at).toISOString()
                    : null,
                created_at: new Date(user.created_at).toISOString(),
                updated_at: new Date(user.updated_at).toISOString(),
            },
            qrs: mappedQRs,
            qr_count: mappedQRs.length,
        });
    } catch (error) {
        sendError(res, (error as Error).message, null, 500);
    }
};
