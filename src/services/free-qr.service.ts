import mongoose from 'mongoose';
import FreeQrGeneration from '../models/FreeQrGeneration.js';
import User from '../models/User.js';
import type { RecordFreeQrDto } from '../dto/free-qr.dto.js';

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface RecordedGeneration {
    id: string;
    url: string;
    created_at: Date;
    /** How many QR codes this user has generated in total (including this one). */
    user_generation_count: number;
}

export class FreeQrService {
    /** Stores one generation event for a signed-in user and bumps their counters. */
    async record(userId: string, dto: RecordFreeQrDto): Promise<RecordedGeneration> {
        if (!mongoose.isValidObjectId(userId)) throw new Error('User not found');
        const exists = await User.exists({ _id: userId });
        if (!exists) throw new Error('User not found');

        const doc = await FreeQrGeneration.create({ user_id: userId, ...dto });

        const user = await User.findByIdAndUpdate(
            userId,
            { $inc: { free_qr_generation_count: 1 }, $set: { free_qr_last_generated_at: doc.created_at } },
            { new: true, projection: { free_qr_generation_count: 1 } }
        );

        return {
            id: String(doc._id),
            url: doc.url,
            created_at: doc.created_at,
            user_generation_count: user?.free_qr_generation_count ?? 1,
        };
    }

    /** Headline numbers for the admin side. */
    async getStats() {
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);
        const daysAgo = (n: number) => new Date(startOfToday.getTime() - n * 24 * 60 * 60 * 1000);

        const [total, today, last7Days, uniqueUsersAgg, signedInViaFreeQr, topUrls, perDay] = await Promise.all([
            FreeQrGeneration.countDocuments({}),
            FreeQrGeneration.countDocuments({ created_at: { $gte: startOfToday } }),
            FreeQrGeneration.countDocuments({ created_at: { $gte: daysAgo(6) } }),
            FreeQrGeneration.aggregate([{ $group: { _id: '$user_id' } }, { $count: 'n' }]),
            User.countDocuments({ login_sources: 'free_qr' }),
            FreeQrGeneration.aggregate([
                { $group: { _id: '$url', count: { $sum: 1 }, last_generated_at: { $max: '$created_at' } } },
                { $sort: { count: -1, last_generated_at: -1 } },
                { $limit: 10 },
            ]),
            FreeQrGeneration.aggregate([
                { $match: { created_at: { $gte: daysAgo(13) } } },
                { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$created_at' } }, count: { $sum: 1 } } },
                { $sort: { _id: 1 } },
            ]),
        ]);

        return {
            total_generations: total,
            generations_today: today,
            generations_last_7_days: last7Days,
            /** People who have pressed Generate at least once. */
            unique_users_generated: uniqueUsersAgg[0]?.n ?? 0,
            /** People who signed in through the free QR generator (login source = 'free_qr'). */
            users_signed_in_via_free_qr: signedInViaFreeQr,
            top_urls: topUrls.map((r) => ({ url: r._id as string, count: r.count as number, last_generated_at: r.last_generated_at as Date })),
            per_day_last_14_days: perDay.map((r) => ({ date: r._id as string, count: r.count as number })),
        };
    }

    /** Paginated list of generations, newest first. Optional URL substring filter and user filter. */
    async list(params: { page: number; limit: number; q?: string; userId?: string; order?: 'asc' | 'desc' }) {
        const filter: Record<string, unknown> = {};
        if (params.q) filter.url = { $regex: escapeRegex(params.q), $options: 'i' };
        if (params.userId && mongoose.isValidObjectId(params.userId)) filter.user_id = params.userId;

        const [total, rows] = await Promise.all([
            FreeQrGeneration.countDocuments(filter),
            FreeQrGeneration.find(filter)
                .sort({ created_at: params.order === 'asc' ? 1 : -1 })
                .skip((params.page - 1) * params.limit)
                .limit(params.limit)
                .populate('user_id', 'name email')
                .lean(),
        ]);

        const items = rows.map((r: any) => ({
            id: String(r._id),
            url: r.url,
            pattern: r.pattern,
            foreground: r.foreground,
            background: r.background,
            error_level: r.error_level,
            size: r.size,
            margin: r.margin,
            created_at: r.created_at,
            user: r.user_id && r.user_id._id
                ? { id: String(r.user_id._id), name: r.user_id.name, email: r.user_id.email }
                : null,
        }));

        return { items, page: params.page, limit: params.limit, total };
    }
}

export const freeQrService = new FreeQrService();
