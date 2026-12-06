/** Licences, the QR codes themselves, scan resolution and analytics. */
import mongoose from 'mongoose';
import { SmartCode, SmartLicence, SmartScan } from '../models/SmartQrCodes.js';
import { ANALYTICS_TIMEZONE, LEVEL_LABELS, SmartLevel } from '../config/smart-qr.config.js';
import { env } from '../config/env.js';
import { HttpError, cleanDestination, intIn, isBot, newSmartToken, plainSlots, readLevel, text } from '../utils/smart-qr.util.js';

const MAX_DESIGN_CHARS = 4000;
const MAX_LOGO_CHARS = 2_900_000; // a 2 MB file as a data URL

export const scanUrl = (token: string) => `${env.frontendUrl}/q/${token}`;

export const isExpired = (licence: { expires_at: Date }) => licence.expires_at.getTime() <= Date.now();

export const licenceDto = (l: any) => ({
    id: String(l._id),
    slots: plainSlots(l.slots),
    used: plainSlots(l.used),
    term: l.term,
    starts_at: l.starts_at,
    expires_at: l.expires_at,
    renewal_price: l.renewal_price,
    status: l.status,
    expired: isExpired(l),
    created_at: l.created_at,
});

/** Scan numbers are only exposed for levels that paid for them. */
export const codeDto = (q: any, licence?: any, includeLogo = false) => ({
    id: String(q._id),
    licence_id: String(q.licence_id),
    token: q.token,
    scan_url: scanUrl(q.token),
    label: q.label,
    destination_url: q.destination_url,
    level: q.level as SmartLevel,
    design: q.design,
    has_logo: !!q.logo_data_url,
    ...(includeLogo ? { logo_data_url: q.logo_data_url } : {}),
    scan_count: q.level === 'basic' ? null : q.scan_count,
    last_scanned_at: q.level === 'basic' ? null : q.last_scanned_at,
    created_at: q.created_at,
    updated_at: q.updated_at,
    ...(licence ? { expires_at: licence.expires_at, expired: isExpired(licence) } : {}),
});

const readDesign = (value: unknown): unknown => {
    if (value === null || value === undefined) return null;
    if (typeof value !== 'object' || Array.isArray(value)) throw new HttpError('Invalid design.');
    // Only flat string / number / boolean settings are stored.
    const flat = Object.entries(value as Record<string, unknown>).filter(
        ([k, v]) => /^[a-zA-Z]\w{0,40}$/.test(k) && ['string', 'number', 'boolean'].includes(typeof v)
    );
    const clean = Object.fromEntries(flat);
    if (JSON.stringify(clean).length > MAX_DESIGN_CHARS) throw new HttpError('Design settings are too large.');
    return clean;
};

const readLogo = (value: unknown): string | null => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string' || !/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(value)) {
        throw new HttpError('The logo must be a PNG, JPG, WebP or SVG image.');
    }
    if (value.length > MAX_LOGO_CHARS) throw new HttpError('That logo is larger than 2 MB.');
    return value;
};

export const dashboard = async (userId: string) => {
    const licences = await SmartLicence.find({ user_id: userId, status: 'active' }).sort({ created_at: -1 });
    const codes = await SmartCode.find({ licence_id: { $in: licences.map((l) => l._id) } })
        .select('-logo_data_url')
        .sort({ created_at: -1 })
        .lean();
    const byLicence = new Map(licences.map((l) => [String(l._id), l]));
    return {
        licences: licences.map(licenceDto),
        qrs: codes.map((c: any) => codeDto(c, byLicence.get(String(c.licence_id)))),
    };
};

export const ownedCode = async (userId: string | null, codeId: string) => {
    if (!mongoose.isValidObjectId(codeId)) throw new HttpError('QR not found.', 404);
    const code = await SmartCode.findOne({ _id: codeId, ...(userId ? { user_id: userId } : {}) });
    if (!code) throw new HttpError('QR not found.', 404);
    const licence = await SmartLicence.findById(code.licence_id);
    if (!licence || licence.status !== 'active') throw new HttpError('QR not found.', 404);
    return { code, licence };
};

export const getCode = async (userId: string | null, codeId: string) => {
    const { code, licence } = await ownedCode(userId, codeId);
    return { qr: codeDto(code, licence, true), licence: licenceDto(licence) };
};

export interface CreateCodeInput {
    licence_id?: unknown;
    level?: unknown;
    label?: unknown;
    destination_url?: unknown;
    design?: unknown;
}

/*
 * How the plan's numbers work. A licence has slots { basic, count, analytics } that were bought: the SUM is how
 * many QR codes it may hold, and `count` / `analytics` are how many of those may have scan counting at the same
 * time ("allowances"). `used` says how many codes currently sit at each level. A code can be moved between
 * levels at any time as long as an allowance is free, so a customer can switch scan counting off on one code
 * and give it to another. `basic` is never limited on its own: only the total and the two allowances are.
 */
const sumOf = (field: 'slots' | 'used') => ({
    $add: [`$${field}.basic`, `$${field}.count`, `$${field}.analytics`].map((p) => ({ $ifNull: [p, 0] })),
});

/** After an admin adds a code or moves a level beyond what was bought, grow the entitlement to match. Admins have no limits. */
const reconcileAdmin = async (licenceId: unknown, level: SmartLevel) => {
    const l = await SmartLicence.findById(licenceId);
    if (!l) return;
    const s = plainSlots(l.slots);
    const u = plainSlots(l.used);
    const over = u.basic + u.count + u.analytics - (s.basic + s.count + s.analytics);
    const inc: Record<string, number> = {};
    if (level !== 'basic' && u[level] > s[level]) {
        inc[`slots.${level}`] = 1;
        // Keep the total unchanged when a spare basic slot can be turned into the allowance.
        if (over <= 0 && s.basic > 0) inc['slots.basic'] = -1;
    } else if (over > 0) {
        inc['slots.basic'] = over;
    }
    if (Object.keys(inc).length) await SmartLicence.updateOne({ _id: l._id }, { $inc: inc });
};

const findActiveLicence = async (userId: string | null, licenceId: unknown) => {
    if (!mongoose.isValidObjectId(licenceId)) throw new HttpError('Plan not found.', 404);
    const licence = await SmartLicence.findOne({
        _id: licenceId as string,
        status: 'active',
        ...(userId ? { user_id: userId } : {}),
    });
    if (!licence) throw new HttpError('Plan not found.', 404);
    if (userId !== null && isExpired(licence)) throw new HttpError('This plan has expired. Renew it to create QR codes.');
    return licence;
};

/** Creates one QR. `userId` null means an admin is acting: expiry and limits do not apply. */
export const createCode = async (userId: string | null, input: CreateCodeInput) => {
    const licence = await findActiveLicence(userId, input.licence_id);
    const admin = userId === null;
    const level = readLevel(input.level);
    const label = text(input.label, 80, 'Name', true);
    const destination = cleanDestination(input.destination_url, env.frontendUrl);
    const design = readDesign(input.design);

    // Claim the room atomically so two requests cannot both take the last one.
    const room: Record<string, unknown>[] = [{ $lt: [sumOf('used'), sumOf('slots')] }];
    if (level !== 'basic') room.push({ $lt: [{ $ifNull: [`$used.${level}`, 0] }, `$slots.${level}`] });
    const claim = await SmartLicence.updateOne(
        admin ? { _id: licence._id } : { _id: licence._id, $expr: { $and: room } },
        { $inc: { [`used.${level}`]: 1 } }
    );
    if (!claim.modifiedCount) {
        const s = plainSlots(licence.slots);
        const u = plainSlots(licence.used);
        throw new HttpError(
            u.basic + u.count + u.analytics >= s.basic + s.count + s.analytics
                ? 'You have created every QR code on this plan.'
                : `All ${s[level]} ${LEVEL_LABELS[level]} allowances are in use. Turn one off on another QR first, or choose Basic.`
        );
    }
    if (admin) await reconcileAdmin(licence._id, level);

    try {
        const code = await SmartCode.create({
            user_id: licence.user_id,
            licence_id: licence._id,
            token: newSmartToken(),
            label,
            destination_url: destination,
            level,
            design,
        });
        return codeDto(code, licence);
    } catch (error) {
        await SmartLicence.updateOne({ _id: licence._id }, { $inc: { [`used.${level}`]: -1 } });
        throw error;
    }
};

export interface CreateManyInput {
    licence_id?: unknown;
    count?: unknown;
    name_prefix?: unknown;
    /** A link, or a pattern with {n} where each code's number goes: https://site.com/menu?table={n}. */
    destination_url?: unknown;
    /** The number of the first code (default 1). It feeds both the names and {n}. */
    start_number?: unknown;
    /** One link per code, in order (the website builds them from a pasted list or from changing parameters). */
    destinations?: unknown;
}

const MAX_BULK_CUSTOMER = 1000;
const MAX_BULK_ADMIN = 2000;

/**
 * Creates many Basic codes in one go (for printing). Their link can be empty and set later; scanning an empty
 * one shows "not set up yet". Scan counting is then given to chosen codes with changeLevel.
 */
export const createManyCodes = async (userId: string | null, input: CreateManyInput) => {
    const licence = await findActiveLicence(userId, input.licence_id);
    const admin = userId === null;
    const count = intIn(input.count, 1, admin ? MAX_BULK_ADMIN : MAX_BULK_CUSTOMER, 'Number of QR codes');
    const prefix = text(input.name_prefix, 60, 'Name') || 'QR';
    const start = input.start_number === undefined || input.start_number === '' || input.start_number === null
        ? 1
        : intIn(input.start_number, 0, 1_000_000, 'Starting number');
    // Every link is built and checked BEFORE anything is claimed, so a bad link creates nothing.
    let destinations: string[];
    if (input.destinations !== undefined && input.destinations !== null) {
        const given = input.destinations;
        if (!Array.isArray(given)) throw new HttpError('The links must be a list.');
        if (given.length !== count) {
            throw new HttpError(`You gave ${given.length} link${given.length === 1 ? '' : 's'} for ${count} QR code${count === 1 ? '' : 's'}. They must match.`);
        }
        destinations = given.map((value, i) => {
            const link = typeof value === 'string' ? value.trim() : '';
            if (!link) return '';
            try {
                return cleanDestination(link, env.frontendUrl);
            } catch (error) {
                throw new HttpError(`Link ${i + 1}: ${(error as Error).message}`);
            }
        });
    } else {
        const raw = typeof input.destination_url === 'string' ? input.destination_url.trim() : '';
        destinations = Array.from({ length: count }, (_, i) =>
            raw ? cleanDestination(raw.split('{n}').join(String(start + i)), env.frontendUrl) : ''
        );
    }

    const claim = await SmartLicence.updateOne(
        admin
            ? { _id: licence._id }
            : { _id: licence._id, $expr: { $lte: [{ $add: [sumOf('used'), count] }, sumOf('slots')] } },
        { $inc: { 'used.basic': count } }
    );
    if (!claim.modifiedCount) {
        const s = plainSlots(licence.slots);
        const u = plainSlots(licence.used);
        const left = Math.max(0, s.basic + s.count + s.analytics - (u.basic + u.count + u.analytics));
        throw new HttpError(left === 0 ? 'You have created every QR code on this plan.' : `You can create ${left} more QR code${left === 1 ? '' : 's'} on this plan.`);
    }
    if (admin) await reconcileAdmin(licence._id, 'basic');

    try {
        const docs = Array.from({ length: count }, (_, i) => ({
            user_id: licence.user_id,
            licence_id: licence._id,
            token: newSmartToken(),
            label: `${prefix} ${start + i}`.slice(0, 80),
            destination_url: destinations[i],
            level: 'basic' as SmartLevel,
            design: null,
        }));
        const created = await SmartCode.insertMany(docs);
        return created.map((c) => codeDto(c, licence));
    } catch (error) {
        await SmartLicence.updateOne({ _id: licence._id }, { $inc: { 'used.basic': -count } });
        throw error;
    }
};

/**
 * Moves a QR to another level (turn scan counting on, off, or to full analytics). Needs a free allowance for
 * Scan count / Analytics. Numbers already collected are kept, and shown again if the level is switched back on.
 */
const changeLevel = async (code: any, licence: any, to: SmartLevel, admin: boolean) => {
    const from = code.level as SmartLevel;
    if (from === to) return;

    // 1. Take the allowance on the new level (Basic needs none).
    const claim = await SmartLicence.updateOne(
        !admin && to !== 'basic'
            ? { _id: licence._id, $expr: { $lt: [{ $ifNull: [`$used.${to}`, 0] }, `$slots.${to}`] } }
            : { _id: licence._id },
        { $inc: { [`used.${to}`]: 1 } }
    );
    if (!claim.modifiedCount) {
        const s = plainSlots(licence.slots);
        throw new HttpError(`All ${s[to]} ${LEVEL_LABELS[to]} allowances are in use. Turn one off on another QR first.`, 409);
    }
    // 2. Move the QR, only if nobody else changed it meanwhile.
    const moved = await SmartCode.findOneAndUpdate({ _id: code._id, level: from }, { $set: { level: to } });
    if (!moved) {
        await SmartLicence.updateOne({ _id: licence._id }, { $inc: { [`used.${to}`]: -1 } });
        throw new HttpError('This QR was changed somewhere else. Reload and try again.', 409);
    }
    // 3. Give back the old level's allowance.
    await SmartLicence.updateOne({ _id: licence._id }, { $inc: { [`used.${from}`]: -1 } });
    code.level = to;
    if (admin) await reconcileAdmin(licence._id, to);
};

export interface UpdateCodeInput {
    label?: unknown;
    destination_url?: unknown;
    design?: unknown;
    logo_data_url?: unknown;
    level?: unknown;
}

export const updateCode = async (userId: string | null, codeId: string, input: UpdateCodeInput) => {
    const { code, licence } = await ownedCode(userId, codeId);
    const admin = userId === null;
    if (!admin && isExpired(licence)) throw new HttpError('This QR has expired. Renew the plan to make changes.');
    if (input.level !== undefined) await changeLevel(code, licence, readLevel(input.level), admin);
    if (input.label !== undefined) code.label = text(input.label, 80, 'Name', true);
    if (input.destination_url !== undefined) code.destination_url = cleanDestination(input.destination_url, env.frontendUrl);
    if (input.design !== undefined) {
        code.design = readDesign(input.design) as any;
        code.markModified('design');
    }
    if (input.logo_data_url !== undefined) code.logo_data_url = readLogo(input.logo_data_url);
    await code.save();
    // The licence numbers changed if the level did.
    const fresh = input.level !== undefined ? await SmartLicence.findById(licence._id) : licence;
    return { ...codeDto(code, licence, true), licence: licenceDto(fresh ?? licence) };
};

export type ResolveResult =
    | { state: 'ok'; url: string }
    | { state: 'expired' }
    | { state: 'unset' }
    | { state: 'invalid' };

/** What happens when someone scans. Counting never delays or breaks the redirect. */
export const resolveScan = async (token: string, userAgent: string | undefined): Promise<ResolveResult> => {
    const clean = String(token || '').toLowerCase();
    if (!/^[a-f0-9]{12}$/.test(clean)) return { state: 'invalid' };
    const code = await SmartCode.findOne({ token: clean }).select('destination_url level licence_id').lean();
    if (!code) return { state: 'invalid' };
    const licence = await SmartLicence.findById(code.licence_id).select('expires_at starts_at status').lean();
    if (!licence || licence.status !== 'active') return { state: 'invalid' };
    if (licence.expires_at.getTime() <= Date.now() || licence.starts_at.getTime() > Date.now()) return { state: 'expired' };
    // Made in bulk and not given a link yet: nothing to open, and nothing to count.
    if (!code.destination_url) return { state: 'unset' };

    if (code.level !== 'basic' && !isBot(userAgent)) {
        const at = new Date();
        void Promise.all([
            // timestamps:false so a scan does not look like an edit of the QR.
            SmartCode.updateOne({ _id: code._id }, { $inc: { scan_count: 1 }, $set: { last_scanned_at: at } }, { timestamps: false }),
            code.level === 'analytics' ? SmartScan.create({ qr_id: code._id, at }) : Promise.resolve(),
        ]).catch((error) => console.error('Smart QR scan was not recorded:', error));
    }
    return { state: 'ok', url: code.destination_url };
};

/** Day-wise and hour-of-day charts, in India time. Analytics-level codes only. */
export const analytics = async (userId: string | null, codeId: string, daysInput: unknown) => {
    const { code } = await ownedCode(userId, codeId);
    if (code.level !== 'analytics') throw new HttpError('Analytics is not included for this QR.', 403);
    const days = [7, 30, 90].includes(Number(daysInput)) ? Number(daysInput) : 30;

    const dayKey = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: ANALYTICS_TIMEZONE }).format(d);
    const keys: string[] = [];
    for (let i = days - 1; i >= 0; i--) keys.push(dayKey(new Date(Date.now() - i * 86_400_000)));
    // India has no daylight saving, so the first day starts at a fixed +05:30.
    const since = new Date(`${keys[0]}T00:00:00+05:30`);

    const match = { $match: { qr_id: code._id, at: { $gte: since } } };
    const [perDay, perHour] = await Promise.all([
        SmartScan.aggregate([
            match,
            { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$at', timezone: ANALYTICS_TIMEZONE } }, count: { $sum: 1 } } },
        ]),
        SmartScan.aggregate([
            match,
            { $group: { _id: { $hour: { date: '$at', timezone: ANALYTICS_TIMEZONE } }, count: { $sum: 1 } } },
        ]),
    ]);
    const dayCounts = new Map(perDay.map((r) => [r._id as string, r.count as number]));
    const hourCounts = new Map(perHour.map((r) => [r._id as number, r.count as number]));

    return {
        days,
        timezone: ANALYTICS_TIMEZONE,
        total_in_range: perDay.reduce((s, r) => s + r.count, 0),
        total_all_time: code.scan_count,
        by_day: keys.map((date) => ({ date, count: dayCounts.get(date) ?? 0 })),
        by_hour: Array.from({ length: 24 }, (_, hour) => ({ hour, count: hourCounts.get(hour) ?? 0 })),
    };
};

/** Permanently removes codes and their scan rows, and frees their slots. */
export const deleteCodes = async (filter: Record<string, unknown>): Promise<number> => {
    const codes = await SmartCode.find(filter).select('_id licence_id level').lean();
    if (!codes.length) return 0;
    const ids = codes.map((c) => c._id);
    await SmartScan.deleteMany({ qr_id: { $in: ids } });
    await SmartCode.deleteMany({ _id: { $in: ids } });
    for (const c of codes) {
        await SmartLicence.updateOne({ _id: c.licence_id }, { $inc: { [`used.${c.level}`]: -1 } });
    }
    return codes.length;
};
