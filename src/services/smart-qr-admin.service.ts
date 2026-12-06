/** Admin side of Smart QR: pricing, offers, offline orders, customer management and clean-up. Admins have no plan limits. */
import mongoose from 'mongoose';
import { SmartCoupon, SmartOrder, SmartPackage } from '../models/SmartQrCommerce.js';
import { SmartAudit, SmartCode, SmartLicence, SmartScan } from '../models/SmartQrCodes.js';
import User from '../models/User.js';
import Admin from '../models/Admin.js';
import { LEVEL_LABELS, SMART_LEVELS } from '../config/smart-qr.config.js';
import {
    HttpError, Slots, addTerm, amountIn, applyTax, dateOrNull, gridPrice, intIn, money, plainSlots, plainTerm,
    readLevel, readSlots, text, totalQty,
} from '../utils/smart-qr.util.js';
import { findTerm, getSettings, priceBook, taxSnapshot } from './smart-qr-catalog.service.js';
import { markPaid, nextOrderNo, orderDto } from './smart-qr-order.service.js';
import { codeDto, deleteCodes, isExpired, licenceDto } from './smart-qr-code.service.js';

const ADMIN_MAX_QTY = 1_000_000;
const PAYMENT_MODES = ['bank_transfer', 'upi', 'cash', 'cheque', 'other', 'free'];
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const objectId = (v: unknown, label: string): string => {
    if (!mongoose.isValidObjectId(v)) throw new HttpError(`${label} not found.`, 404);
    return String(v);
};

export const audit = async (adminId: string, action: string, summary: string, detail?: unknown) => {
    const admin = await Admin.findById(adminId).select('name').lean();
    await SmartAudit.create({ admin_id: adminId, admin_name: admin?.name ?? 'Admin', action, summary, detail: detail ?? null });
};

// ─── Settings ────────────────────────────────────────────────────────────────

export const settingsDto = (s: any) => ({
    currency: s.currency,
    terms: s.terms.map(plainTerm),
    slab_minimums: [...s.slab_minimums],
    prices: priceBook(s).prices,
    auto_offers: s.auto_offers.map((o: any) => ({
        name: o.name, type: o.type, value: o.value, term_keys: [...o.term_keys], min_qty: o.min_qty, active: o.active,
    })),
    tax: { ...taxSnapshot(s), invoice_prefix: s.tax.invoice_prefix, ask_customer_gstin: s.tax.ask_customer_gstin },
    policy_text: s.policy_text,
});

const readTerms = (value: unknown) => {
    if (!Array.isArray(value) || !value.length || value.length > 20) throw new HttpError('Add between 1 and 20 terms.');
    const keys = new Set<string>();
    return value.map((t: any) => {
        const unit = ['day', 'month', 'year'].includes(t?.unit) ? t.unit : null;
        if (!unit) throw new HttpError('Each term needs days, months or years.');
        const amount = intIn(t.value, 1, 3650, 'Term length');
        const key = `${amount}${unit[0]}`;
        if (keys.has(key)) throw new HttpError('Two terms have the same length.');
        keys.add(key);
        return { key, unit, value: amount, label: text(t.label, 30, 'Term name', true), active: t.active !== false };
    });
};

const readOffers = (value: unknown) => {
    if (!Array.isArray(value) || value.length > 20) throw new HttpError('Offers are invalid.');
    return value.map((o: any) => {
        const type = o?.type === 'fixed' ? 'fixed' : 'percent';
        return {
            name: text(o?.name, 60, 'Offer name', true),
            type,
            value: amountIn(o?.value, 'Offer value', type === 'percent' ? 100 : 100_000_000),
            term_keys: Array.isArray(o?.term_keys) ? o.term_keys.map(String) : [],
            min_qty: intIn(o?.min_qty ?? 1, 1, ADMIN_MAX_QTY, 'Minimum quantity'),
            active: o?.active !== false,
        };
    });
};

export const updateSettings = async (adminId: string, body: any) => {
    const s = await getSettings();
    const changed: string[] = [];
    if (body.terms !== undefined) {
        s.set('terms', readTerms(body.terms));
        changed.push('terms');
    }
    if (body.slab_minimums !== undefined) {
        if (!Array.isArray(body.slab_minimums) || body.slab_minimums.length > 15) throw new HttpError('Slabs are invalid.');
        const mins = [...new Set<number>(body.slab_minimums.map((m: unknown) => intIn(m, 1, ADMIN_MAX_QTY, 'Slab start')))].sort((a, b) => a - b);
        if (mins[0] !== 1) throw new HttpError('The first slab must start at 1.');
        s.set('slab_minimums', mins);
        changed.push('quantity slabs');
    }
    if (body.prices !== undefined) {
        if (!Array.isArray(body.prices) || body.prices.length > 1500) throw new HttpError('Price grid is invalid.');
        s.set('prices', body.prices.map((p: any) => ({
            min_qty: intIn(p?.min_qty, 1, ADMIN_MAX_QTY, 'Slab start'),
            level: readLevel(p?.level),
            term_key: text(p?.term_key, 12, 'Term', true),
            price: amountIn(p?.price, 'Price'),
        })));
        changed.push('price grid');
    }
    if (body.auto_offers !== undefined) {
        s.set('auto_offers', readOffers(body.auto_offers));
        changed.push('automatic offers');
    }
    if (body.tax !== undefined) {
        const t = body.tax ?? {};
        s.set('tax', {
            enabled: t.enabled === true,
            name: text(t.name, 20, 'Tax name') || 'GST',
            rate: amountIn(t.rate ?? 0, 'Tax rate', 100),
            inclusive: t.inclusive === true,
            business_name: text(t.business_name, 120, 'Business name'),
            gstin: text(t.gstin, 20, 'GSTIN').toUpperCase(),
            address: text(t.address, 300, 'Address'),
            hsn: text(t.hsn, 20, 'HSN/SAC code'),
            invoice_prefix: text(t.invoice_prefix, 12, 'Invoice prefix'),
            ask_customer_gstin: t.ask_customer_gstin === true,
        });
        changed.push('tax and invoice details');
    }
    if (body.policy_text !== undefined) {
        s.set('policy_text', text(body.policy_text, 2000, 'Policy text', true));
        changed.push('purchase policy');
    }
    await s.save();
    if (changed.length) {
        await audit(adminId, 'settings.update', `Changed ${changed.join(', ')}`, settingsDto(s));
    }
    return settingsDto(s);
};

// ─── Packages ────────────────────────────────────────────────────────────────

const packageAdminDto = (p: any) => ({
    id: String(p._id), name: p.name, description: p.description, slots: plainSlots(p.slots), term_key: p.term_key,
    price_mode: p.price_mode, fixed_price: p.fixed_price, discount_percent: p.discount_percent,
    popular: p.popular, active: p.active, sort: p.sort,
});

const readPackage = async (body: any) => {
    const settings = await getSettings();
    return {
        name: text(body?.name, 60, 'Package name', true),
        description: text(body?.description, 200, 'Description'),
        slots: readSlots(body?.slots, ADMIN_MAX_QTY),
        term_key: findTerm(settings, body?.term_key, false).key,
        price_mode: body?.price_mode === 'discount' ? 'discount' : 'fixed',
        fixed_price: amountIn(body?.fixed_price ?? 0, 'Price'),
        discount_percent: amountIn(body?.discount_percent ?? 0, 'Discount', 100),
        popular: body?.popular === true,
        active: body?.active !== false,
        sort: intIn(body?.sort ?? 0, 0, 1000, 'Display order'),
    };
};

export const listPackages = async () => (await SmartPackage.find().sort({ sort: 1, created_at: 1 })).map(packageAdminDto);

export const savePackage = async (adminId: string, id: string | null, body: unknown) => {
    const data = await readPackage(body);
    if (data.price_mode === 'fixed' && data.fixed_price <= 0) throw new HttpError('Enter the package price.');
    const doc = id
        ? await SmartPackage.findByIdAndUpdate(objectId(id, 'Package'), data, { new: true })
        : await SmartPackage.create(data);
    if (!doc) throw new HttpError('Package not found.', 404);
    await audit(adminId, id ? 'package.update' : 'package.create', `${id ? 'Updated' : 'Created'} package "${data.name}"`, data);
    return packageAdminDto(doc);
};

export const removePackage = async (adminId: string, id: string) => {
    const doc = await SmartPackage.findByIdAndDelete(objectId(id, 'Package'));
    if (!doc) throw new HttpError('Package not found.', 404);
    await audit(adminId, 'package.delete', `Deleted package "${doc.name}"`);
};

// ─── Coupons ─────────────────────────────────────────────────────────────────

const couponDto = (c: any, uses = 0) => ({
    id: String(c._id), code: c.code, description: c.description, type: c.type, value: c.value, max_discount: c.max_discount,
    min_order: c.min_order, valid_from: c.valid_from, valid_to: c.valid_to, usage_limit: c.usage_limit,
    per_user_limit: c.per_user_limit, applies_custom: c.applies_custom, applies_packages: c.applies_packages,
    term_keys: [...c.term_keys], stackable: c.stackable, renewal_eligible: c.renewal_eligible, active: c.active, uses,
});

const optionalInt = (v: unknown, label: string) => (v === null || v === undefined || v === '' ? null : intIn(v, 1, ADMIN_MAX_QTY, label));

export const listCoupons = async () => {
    const [coupons, uses] = await Promise.all([
        SmartCoupon.find().sort({ created_at: -1 }),
        SmartOrder.aggregate([{ $match: { status: 'paid', coupon_code: { $ne: null } } }, { $group: { _id: '$coupon_code', n: { $sum: 1 } } }]),
    ]);
    const map = new Map(uses.map((u) => [u._id, u.n]));
    return coupons.map((c) => couponDto(c, map.get(c.code) ?? 0));
};

export const saveCoupon = async (adminId: string, id: string | null, body: any) => {
    const type = body?.type === 'fixed' ? 'fixed' : 'percent';
    const code = text(body?.code, 30, 'Coupon code', true).toUpperCase();
    if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw new HttpError('Use 3 to 30 letters, numbers, - or _ in the code.');
    const data = {
        code,
        description: text(body?.description, 200, 'Description'),
        type,
        value: amountIn(body?.value, 'Discount', type === 'percent' ? 100 : 100_000_000),
        max_discount: body?.max_discount ? amountIn(body.max_discount, 'Maximum discount') : null,
        min_order: amountIn(body?.min_order || 0, 'Minimum order'),
        valid_from: dateOrNull(body?.valid_from, 'Start date'),
        valid_to: dateOrNull(body?.valid_to, 'End date'),
        usage_limit: optionalInt(body?.usage_limit, 'Total uses'),
        per_user_limit: optionalInt(body?.per_user_limit, 'Uses per customer'),
        applies_custom: body?.applies_custom !== false,
        applies_packages: body?.applies_packages !== false,
        term_keys: Array.isArray(body?.term_keys) ? body.term_keys.map(String) : [],
        stackable: body?.stackable === true,
        renewal_eligible: body?.renewal_eligible === true,
        active: body?.active !== false,
    };
    if (data.value <= 0) throw new HttpError('The discount must be more than 0.');
    if (data.valid_from && data.valid_to && data.valid_to < data.valid_from) throw new HttpError('The end date is before the start date.');
    try {
        const doc = id
            ? await SmartCoupon.findByIdAndUpdate(objectId(id, 'Coupon'), data, { new: true })
            : await SmartCoupon.create(data);
        if (!doc) throw new HttpError('Coupon not found.', 404);
        await audit(adminId, id ? 'coupon.update' : 'coupon.create', `${id ? 'Updated' : 'Created'} coupon ${code}`, data);
        return couponDto(doc);
    } catch (error) {
        if ((error as any)?.code === 11000) throw new HttpError('A coupon with this code already exists.', 409);
        throw error;
    }
};

export const removeCoupon = async (adminId: string, id: string) => {
    const doc = await SmartCoupon.findByIdAndDelete(objectId(id, 'Coupon'));
    if (!doc) throw new HttpError('Coupon not found.', 404);
    await audit(adminId, 'coupon.delete', `Deleted coupon ${doc.code}`);
};

// ─── Overview, orders, customers ─────────────────────────────────────────────

export const stats = async () => {
    const now = new Date();
    const soon = new Date(now.getTime() + 7 * 86_400_000);
    const [revenue, active, expiring, expired, codes, scans, attention] = await Promise.all([
        SmartOrder.aggregate([
            { $match: { status: 'paid' } },
            { $group: { _id: '$source', total: { $sum: '$amounts.total' }, orders: { $sum: 1 } } },
        ]),
        SmartLicence.countDocuments({ status: 'active', expires_at: { $gt: now } }),
        SmartLicence.countDocuments({ status: 'active', expires_at: { $gt: now, $lte: soon } }),
        SmartLicence.countDocuments({ status: 'active', expires_at: { $lte: now } }),
        SmartCode.countDocuments(),
        SmartCode.aggregate([{ $group: { _id: null, n: { $sum: '$scan_count' } } }]),
        SmartOrder.countDocuments({ fulfilment_error: { $ne: null } }),
    ]);
    const by = (source: string) => revenue.find((r) => r._id === source) ?? { total: 0, orders: 0 };
    return {
        revenue_online: money(by('online').total),
        revenue_offline: money(by('admin').total),
        orders_paid: by('online').orders + by('admin').orders,
        active_plans: active,
        expiring_7_days: expiring,
        expired_plans: expired,
        smart_qrs: codes,
        scans_counted: scans[0]?.n ?? 0,
        orders_needing_attention: attention,
    };
};

const paging = (query: any) => ({
    page: Math.max(1, parseInt(String(query.page ?? '1'), 10) || 1),
    limit: Math.min(100, Math.max(1, parseInt(String(query.limit ?? '20'), 10) || 20)),
});

const matchingUserIds = async (q: string) => {
    const rx = new RegExp(escapeRegex(q.slice(0, 100)), 'i');
    return (await User.find({ $or: [{ email: rx }, { name: rx }] }).select('_id').limit(500).lean()).map((u) => u._id);
};

export const listOrdersAdmin = async (query: any) => {
    const { page, limit } = paging(query);
    const filter: Record<string, unknown> = {};
    if (['pending', 'paid', 'cancelled', 'failed'].includes(query.status)) filter.status = query.status;
    if (['online', 'admin'].includes(query.source)) filter.source = query.source;
    const q = String(query.q ?? '').trim();
    if (q) filter.$or = [{ order_no: new RegExp(escapeRegex(q), 'i') }, { user_id: { $in: await matchingUserIds(q) } }];
    const [total, rows] = await Promise.all([
        SmartOrder.countDocuments(filter),
        SmartOrder.find(filter).sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).populate('user_id', 'name email'),
    ]);
    return {
        page, limit, total,
        items: rows.map((o: any) => ({
            ...orderDto({ ...o.toObject(), licence_id: o.licence_id }),
            note: o.note,
            customer: o.user_id ? { id: String(o.user_id._id), name: o.user_id.name, email: o.user_id.email } : null,
        })),
    };
};

export const getOrderAdmin = async (id: string) => {
    const o: any = await SmartOrder.findById(objectId(id, 'Order'));
    if (!o) throw new HttpError('Order not found.', 404);
    return { ...orderDto(o), note: o.note };
};

/** Unpaid orders are simply cancelled. Cancelling a paid purchase also cancels the plan it created. */
export const cancelOrderAdmin = async (adminId: string, id: string) => {
    const order = await SmartOrder.findById(objectId(id, 'Order'));
    if (!order) throw new HttpError('Order not found.', 404);
    if (order.status === 'cancelled') return orderDto(order);
    if (order.status === 'paid' && order.kind !== 'new') {
        throw new HttpError('A paid renewal or upgrade cannot be cancelled. Change the plan expiry instead.', 409);
    }
    if (order.status === 'paid' && order.licence_id) {
        await SmartLicence.updateOne({ _id: order.licence_id }, { $set: { status: 'cancelled' } });
    }
    order.status = 'cancelled';
    await order.save();
    await audit(adminId, 'order.cancel', `Cancelled order ${order.order_no}`);
    return orderDto(order);
};

export const listLicences = async (query: any) => {
    const { page, limit } = paging(query);
    const now = new Date();
    const filter: Record<string, unknown> = { status: 'active' };
    if (query.state === 'active') filter.expires_at = { $gt: now };
    if (query.state === 'expired') filter.expires_at = { $lte: now };
    if (query.state === 'expiring') filter.expires_at = { $gt: now, $lte: new Date(now.getTime() + 7 * 86_400_000) };
    if (query.state === 'cancelled') filter.status = 'cancelled';
    const q = String(query.q ?? '').trim();
    if (q) filter.user_id = { $in: await matchingUserIds(q) };
    const [total, rows] = await Promise.all([
        SmartLicence.countDocuments(filter),
        SmartLicence.find(filter)
            .sort(query.state === 'expiring' ? { expires_at: 1 } : { created_at: -1 })
            .skip((page - 1) * limit).limit(limit).populate('user_id', 'name email'),
    ]);
    return {
        page, limit, total,
        items: rows.map((l: any) => ({
            ...licenceDto(l),
            customer: l.user_id ? { id: String(l.user_id._id), name: l.user_id.name, email: l.user_id.email } : null,
        })),
    };
};

export const licenceDetail = async (id: string) => {
    const licence: any = await SmartLicence.findById(objectId(id, 'Plan'));
    if (!licence || licence.status === 'deleted') throw new HttpError('Plan not found.', 404);
    const [user, codes, orders] = await Promise.all([
        User.findById(licence.user_id).select('name email google_id'),
        SmartCode.find({ licence_id: licence._id }).select('-logo_data_url').sort({ created_at: -1 }),
        SmartOrder.find({ licence_id: licence._id }).sort({ created_at: -1 }),
    ]);
    return {
        licence: licenceDto(licence),
        customer: user
            ? { id: String(user._id), name: user.name, email: user.email, has_logged_in: !user.google_id.startsWith('pending:') }
            : null,
        qrs: codes.map((c) => codeDto(c, licence)),
        orders: orders.map((o: any) => ({ ...orderDto(o), note: o.note })),
    };
};

// ─── Offline (admin) orders ──────────────────────────────────────────────────

/** Finds the customer by Google email, or creates a placeholder that their first Google login claims. */
const customerByEmail = async (emailInput: unknown, nameInput: unknown) => {
    const email = text(emailInput, 200, 'Customer email', true).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError('Enter a valid customer email.');
    const existing = await User.findOne({ email });
    if (existing) return existing;
    const name = text(nameInput, 120, 'Customer name', true);
    return User.create({ email, name, google_id: `pending:${email}`, signup_source: 'admin_smart_qr' });
};

const readPayment = (p: any) => {
    const mode = PAYMENT_MODES.includes(p?.mode) ? (p.mode as string) : null;
    if (!mode) throw new HttpError('Choose how the customer paid.');
    return {
        mode,
        reference: text(p?.reference, 100, 'Payment reference'),
        paidAt: dateOrNull(p?.paid_at, 'Payment date') ?? new Date(),
    };
};

const adminAmounts = async (list: number, body: any) => {
    const settings = await getSettings();
    const discount = amountIn(body.discount || 0, 'Discount');
    if (discount > list) throw new HttpError('The discount is more than the price.');
    const tax = { ...taxSnapshot(settings), enabled: body.apply_tax === true && settings.tax.enabled };
    return {
        tax,
        amounts: { list, offer_discount: 0, coupon_discount: discount, ...applyTax(money(list - discount), tax) },
    };
};

const placeAdminOrder = async (
    adminId: string,
    fields: Record<string, unknown>,
    body: any,
    dates: { startsAt?: Date | null; expiresAt?: Date | null } = {}
) => {
    const payment = readPayment(body.payment);
    const orderNo = await nextOrderNo();
    const pending = await SmartOrder.create({
        ...fields,
        order_no: orderNo,
        source: 'admin',
        note: text(body.note, 500, 'Note'),
        created_by_admin: adminId,
    });
    const paid = await markPaid(String(pending._id), {
        provider: 'offline',
        providerRef: payment.reference || orderNo,
        mode: payment.mode,
        reference: payment.reference,
        paidAt: payment.paidAt,
        issueInvoice: body.issue_invoice === true,
        ...dates,
    });
    if (paid.fulfilment_error) throw new HttpError(`Order ${orderNo} was saved but could not be applied: ${paid.fulfilment_error}`);
    return paid;
};

export const createOfflinePurchase = async (adminId: string, body: any) => {
    const settings = await getSettings();
    const term = findTerm(settings, body.term_key, false);
    const slots: Slots = readSlots(body.slots, ADMIN_MAX_QTY);
    const startsAt = dateOrNull(body.starts_at, 'Start date') ?? new Date();
    const expiresAt = dateOrNull(body.expires_at, 'Expiry date') ?? addTerm(startsAt, term);
    if (expiresAt <= startsAt) throw new HttpError('The expiry date must be after the start date.');

    let list: number;
    if (body.price !== undefined && body.price !== null && body.price !== '') list = amountIn(body.price, 'Price');
    else {
        try {
            list = gridPrice(priceBook(settings), slots, term).total;
        } catch {
            throw new HttpError('The price grid cannot price this order. Enter a custom price.');
        }
    }
    const { amounts, tax } = await adminAmounts(list, body);
    const renewalPrice = body.renewal_price !== undefined && body.renewal_price !== null && body.renewal_price !== ''
        ? amountIn(body.renewal_price, 'Renewal price') : null;
    readPayment(body.payment); // validate before a customer record is created
    const user = await customerByEmail(body.email, body.name);

    const order = await placeAdminOrder(adminId, {
        user_id: user._id,
        kind: 'new',
        term,
        slots,
        amounts,
        tax,
        lines: [{ label: `${totalQty(slots)} Smart QR · ${term.label}`, level: null, qty: 1, unit_price: list, amount: list }],
        billing: { name: user.name, email: user.email, company: text(body.company, 120, 'Company name'), gstin: text(body.gstin, 15, 'GSTIN').toUpperCase() },
    }, body, { startsAt, expiresAt });

    if (renewalPrice !== null) await SmartLicence.updateOne({ _id: order.licence_id }, { $set: { renewal_price: renewalPrice } });
    await audit(adminId, 'order.offline', `Created ${totalQty(slots)} Smart QR slot(s) for ${user.email} (${order.order_no})`, { slots, term: term.key, amounts });
    return { order: orderDto(order), licence_id: String(order.licence_id) };
};

const activeLicence = async (id: string) => {
    const licence = await SmartLicence.findOne({ _id: objectId(id, 'Plan'), status: 'active' });
    if (!licence) throw new HttpError('Plan not found.', 404);
    const user = await User.findById(licence.user_id).select('name email');
    if (!user) throw new HttpError('Customer not found.', 404);
    return { licence, user };
};

export const renewForCustomer = async (adminId: string, licenceId: string, body: any) => {
    const { licence, user } = await activeLicence(licenceId);
    const settings = await getSettings();
    const current = plainTerm(licence.term);
    const term = body.term_key && body.term_key !== current.key ? findTerm(settings, body.term_key, false) : current;
    const expiresAt = dateOrNull(body.expires_at, 'Expiry date');
    if (expiresAt && expiresAt <= new Date()) throw new HttpError('The new expiry date must be in the future.');
    const custom = body.price !== undefined && body.price !== null && body.price !== '';
    if (!custom && term.key !== current.key) throw new HttpError('Enter the price for the new term.');
    const list = custom ? amountIn(body.price, 'Price') : licence.renewal_price;
    const { amounts, tax } = await adminAmounts(list, body);
    const order = await placeAdminOrder(adminId, {
        user_id: licence.user_id,
        licence_id: licence._id,
        kind: 'renew',
        term,
        slots: plainSlots(licence.slots),
        amounts,
        tax,
        lines: [{ label: `Renewal · ${term.label}`, level: null, qty: 1, unit_price: list, amount: list }],
        billing: { name: user.name, email: user.email },
    }, body, { expiresAt });
    await audit(adminId, 'order.renew', `Renewed a plan for ${user.email} (${order.order_no})`, { term: term.key, amounts });
    return orderDto(order);
};

export const upgradeForCustomer = async (adminId: string, licenceId: string, body: any) => {
    const { licence, user } = await activeLicence(licenceId);
    const from = readLevel(body.from);
    const to = readLevel(body.to);
    if (SMART_LEVELS.indexOf(to) <= SMART_LEVELS.indexOf(from)) throw new HttpError('Choose a higher QR type.');
    let qrId: string | null = null;
    let qty = 1;
    if (body.qr_id) {
        const qr = await SmartCode.findOne({ _id: objectId(body.qr_id, 'QR'), licence_id: licence._id, level: from });
        if (!qr) throw new HttpError('QR not found.', 404);
        qrId = String(qr._id);
    } else {
        qty = intIn(body.qty ?? 1, 1, ADMIN_MAX_QTY, 'Quantity');
        const free = from === 'basic' ? plainSlots(licence.slots).basic : plainSlots(licence.slots)[from] - plainSlots(licence.used)[from];
        if (qty > free) throw new HttpError(`Only ${free} ${LEVEL_LABELS[from]} slot(s) can be upgraded. Upgrade a specific QR instead.`);
    }
    const price = amountIn(body.price || 0, 'Price');
    const { amounts, tax } = await adminAmounts(price, body);
    const order = await placeAdminOrder(adminId, {
        user_id: licence.user_id,
        licence_id: licence._id,
        kind: 'upgrade',
        term: plainTerm(licence.term),
        slots: plainSlots(licence.slots),
        upgrade: { from, to, qty, qr_id: qrId },
        amounts,
        tax,
        lines: [{ label: `Upgrade ${LEVEL_LABELS[from]} → ${LEVEL_LABELS[to]}`, level: to, qty, unit_price: money(price / qty), amount: price }],
        billing: { name: user.name, email: user.email },
    }, body);
    await audit(adminId, 'order.upgrade', `Upgraded ${qty} slot(s) for ${user.email} (${order.order_no})`);
    return orderDto(order);
};

export const updateLicence = async (adminId: string, licenceId: string, body: any) => {
    const { licence, user } = await activeLicence(licenceId);
    const changes: string[] = [];
    const expiresAt = dateOrNull(body.expires_at, 'Expiry date');
    if (expiresAt) {
        changes.push(`expiry ${licence.expires_at.toISOString()} → ${expiresAt.toISOString()}`);
        licence.expires_at = expiresAt;
    }
    if (body.renewal_price !== undefined && body.renewal_price !== '') {
        const price = amountIn(body.renewal_price, 'Renewal price');
        changes.push(`renewal price ${licence.renewal_price} → ${price}`);
        licence.renewal_price = price;
    }
    if (!changes.length) throw new HttpError('Nothing to change.');
    await licence.save();
    await audit(adminId, 'licence.update', `Changed ${changes.join('; ')} for ${user.email}`);
    return licenceDto(licence);
};

// ─── Scan data and clean-up ──────────────────────────────────────────────────

export const clearScans = async (adminId: string, body: any) => {
    const scope = ['qr', 'user', 'all'].includes(body.scope) ? body.scope : null;
    if (!scope) throw new HttpError('Choose what to clear.');
    const mode = body.mode === 'all' ? 'all' : 'timestamps';
    let filter: Record<string, unknown> = {};
    if (scope === 'qr') filter = { _id: objectId(body.id, 'QR') };
    else if (scope === 'user') filter = { user_id: objectId(body.id, 'Customer') };
    else if (body.confirm !== 'CLEAR') throw new HttpError('Type CLEAR to confirm clearing all scan data.');

    const ids = (await SmartCode.find(filter).select('_id').lean()).map((c) => c._id);
    const removed = await SmartScan.deleteMany(scope === 'all' ? {} : { qr_id: { $in: ids } });
    if (mode === 'all') {
        await SmartCode.updateMany({ _id: { $in: ids } }, { $set: { scan_count: 0, last_scanned_at: null } }, { timestamps: false });
    }
    await audit(adminId, 'scans.clear', `Cleared ${mode === 'all' ? 'counts and timestamps' : 'timestamps'} (${scope}, ${ids.length} QR, ${removed.deletedCount} rows)`, { scope, mode, id: body.id ?? null });
    return { qrs: ids.length, timestamps_removed: removed.deletedCount, counters_reset: mode === 'all' };
};

/** Permanent. Only expired (or cancelled) plans can be removed. Orders are kept as the sales record. */
export const deleteExpiredLicences = async (adminId: string, ids: unknown) => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200) throw new HttpError('Select the plans to delete.');
    const licences = await SmartLicence.find({ _id: { $in: ids.map((i) => objectId(i, 'Plan')) }, status: { $ne: 'deleted' } });
    if (licences.some((l) => l.status === 'active' && !isExpired(l))) throw new HttpError('Only expired plans can be deleted.', 409);
    const qrs = await deleteCodes({ licence_id: { $in: licences.map((l) => l._id) } });
    await SmartLicence.updateMany({ _id: { $in: licences.map((l) => l._id) } }, { $set: { status: 'deleted' } });
    await audit(adminId, 'licence.delete', `Deleted ${licences.length} expired plan(s) with ${qrs} QR code(s)`, { ids });
    return { plans: licences.length, qrs };
};

export const deleteExpiredCode = async (adminId: string, codeId: string) => {
    const code = await SmartCode.findById(objectId(codeId, 'QR'));
    if (!code) throw new HttpError('QR not found.', 404);
    const licence = await SmartLicence.findById(code.licence_id);
    if (licence && licence.status === 'active' && !isExpired(licence)) throw new HttpError('Only expired QR codes can be deleted.', 409);
    await deleteCodes({ _id: code._id });
    await audit(adminId, 'qr.delete', `Deleted expired QR "${code.label}" (${code.token})`);
};

export const listAudit = async (query: any) => {
    const { page, limit } = paging(query);
    const [total, rows] = await Promise.all([
        SmartAudit.countDocuments(),
        SmartAudit.find().sort({ created_at: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    ]);
    return {
        page, limit, total,
        items: rows.map((r: any) => ({ id: String(r._id), admin_name: r.admin_name, action: r.action, summary: r.summary, created_at: r.created_at })),
    };
};
