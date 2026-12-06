/** Public catalogue and the single server-side price calculation used by quotes and orders. */
import mongoose from 'mongoose';
import { SmartCoupon, SmartOrder, SmartPackage, SmartSettings } from '../models/SmartQrCommerce.js';
import { SmartLicence, SmartCode } from '../models/SmartQrCodes.js';
import {
    LEVEL_LABELS,
    MAX_ONLINE_QUANTITY,
    PENDING_ORDER_MINUTES,
    SMART_LEVELS,
    testPaymentsEnabled,
} from '../config/smart-qr.config.js';
import {
    HttpError,
    Line,
    PriceBook,
    Slots,
    Term,
    applyTax,
    discountOf,
    gridPrice,
    intIn,
    money,
    plainSlots,
    plainTerm,
    readLevel,
    readSlots,
    slabFor,
    totalQty,
    unitPrice,
} from '../utils/smart-qr.util.js';

export const getSettings = async () => {
    const doc = await SmartSettings.findOneAndUpdate(
        { singleton: 'smart-qr' },
        { $setOnInsert: { singleton: 'smart-qr' } },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    return doc!;
};

export const priceBook = (settings: any): PriceBook => ({
    slab_minimums: [...settings.slab_minimums],
    prices: settings.prices.map((p: any) => ({ min_qty: p.min_qty, level: p.level, term_key: p.term_key, price: p.price })),
});

export const findTerm = (settings: any, key: unknown, activeOnly = true): Term => {
    const term = settings.terms.find((t: any) => t.key === key);
    if (!term || (activeOnly && !term.active)) throw new HttpError('Choose a valid term.');
    return plainTerm(term);
};

export const taxSnapshot = (settings: any) => {
    const t = settings.tax;
    return {
        enabled: !!t.enabled,
        name: t.name,
        rate: t.rate,
        inclusive: !!t.inclusive,
        business_name: t.business_name,
        gstin: t.gstin,
        address: t.address,
        hsn: t.hsn,
    };
};

/** Price of a package from today's settings; null if the grid cannot price it. */
const packagePricing = (book: PriceBook, pkg: any, term: Term) => {
    const slots = plainSlots(pkg.slots);
    let grid: number | null = null;
    try {
        grid = gridPrice(book, slots, term).total;
    } catch {
        grid = null;
    }
    if (pkg.price_mode === 'discount') {
        if (grid === null) return null;
        return { price: money(grid - discountOf('percent', pkg.discount_percent, grid)), compare_at: grid };
    }
    return { price: money(pkg.fixed_price), compare_at: grid !== null && grid > pkg.fixed_price ? grid : null };
};

export const publicCatalog = async () => {
    const settings = await getSettings();
    const book = priceBook(settings);
    const packages = await SmartPackage.find({ active: true }).sort({ sort: 1, created_at: 1 }).lean();
    const terms = settings.terms.filter((t: any) => t.active).map(plainTerm);

    return {
        currency: settings.currency,
        terms,
        slab_minimums: [...book.slab_minimums].sort((a, b) => a - b),
        prices: book.prices,
        packages: packages.flatMap((p: any) => {
            const term = terms.find((t) => t.key === p.term_key);
            if (!term) return [];
            const pricing = packagePricing(book, p, term);
            if (!pricing) return [];
            return [{
                id: String(p._id),
                name: p.name,
                description: p.description,
                slots: plainSlots(p.slots),
                term,
                popular: p.popular,
                ...pricing,
            }];
        }),
        auto_offers: settings.auto_offers
            .filter((o: any) => o.active)
            .map((o: any) => ({ name: o.name, type: o.type, value: o.value, term_keys: [...o.term_keys], min_qty: o.min_qty })),
        tax: {
            enabled: settings.tax.enabled,
            name: settings.tax.name,
            rate: settings.tax.rate,
            inclusive: settings.tax.inclusive,
            ask_customer_gstin: settings.tax.ask_customer_gstin,
        },
        policy_text: settings.policy_text,
        test_payments: testPaymentsEnabled(),
        max_quantity: MAX_ONLINE_QUANTITY,
    };
};

export interface CartInput {
    kind?: unknown;
    package_id?: unknown;
    slots?: unknown;
    term_key?: unknown;
    coupon_code?: unknown;
    licence_id?: unknown;
    from?: unknown;
    to?: unknown;
    qty?: unknown;
    qr_id?: unknown;
}

export const ownedLicence = async (userId: string, licenceId: unknown) => {
    if (!mongoose.isValidObjectId(licenceId)) throw new HttpError('Plan not found.', 404);
    const licence = await SmartLicence.findOne({ _id: licenceId as string, user_id: userId, status: 'active' });
    if (!licence) throw new HttpError('Plan not found.', 404);
    return licence;
};

/** How many orders already use a coupon: paid ones, plus recent unpaid ones that are still holding it. */
const couponUses = (code: string, userId?: string) =>
    SmartOrder.countDocuments({
        coupon_code: code,
        ...(userId ? { user_id: userId } : {}),
        $or: [
            { status: 'paid' },
            { status: 'pending', created_at: { $gte: new Date(Date.now() - PENDING_ORDER_MINUTES * 60_000) } },
        ],
    });

interface CouponContext {
    userId?: string;
    kind: 'new' | 'renew' | 'upgrade';
    isPackage: boolean;
    packageDiscounted: boolean;
    termKey: string;
    list: number;
}

/** Returns the coupon if it can be used, otherwise throws a customer-readable reason. */
const checkCoupon = async (rawCode: string, ctx: CouponContext) => {
    const code = rawCode.trim().toUpperCase().slice(0, 30);
    const coupon = await SmartCoupon.findOne({ code, active: true });
    if (!coupon) throw new HttpError('That coupon code is not valid.');
    const now = new Date();
    if (coupon.valid_from && coupon.valid_from > now) throw new HttpError('This coupon is not active yet.');
    if (coupon.valid_to && coupon.valid_to < now) throw new HttpError('This coupon has expired.');
    if (ctx.kind === 'upgrade') throw new HttpError('Coupons cannot be used on upgrades.');
    if (ctx.kind === 'renew' && !coupon.renewal_eligible) throw new HttpError('This coupon cannot be used on renewals.');
    if (ctx.kind === 'new') {
        if (ctx.isPackage && !coupon.applies_packages) throw new HttpError('This coupon does not apply to packages.');
        if (!ctx.isPackage && !coupon.applies_custom) throw new HttpError('This coupon only applies to packages.');
    }
    if (coupon.term_keys.length && !coupon.term_keys.includes(ctx.termKey)) {
        throw new HttpError('This coupon does not apply to the selected term.');
    }
    if (ctx.list < coupon.min_order) throw new HttpError(`This coupon needs an order of at least ₹${coupon.min_order}.`);
    if (ctx.packageDiscounted && !coupon.stackable) {
        throw new HttpError('This coupon cannot be combined with a discounted package.');
    }
    if (coupon.usage_limit !== null && coupon.usage_limit !== undefined && (await couponUses(code)) >= coupon.usage_limit) {
        throw new HttpError('This coupon has been fully used.');
    }
    if (ctx.userId && coupon.per_user_limit !== null && coupon.per_user_limit !== undefined
        && (await couponUses(code, ctx.userId)) >= coupon.per_user_limit) {
        throw new HttpError('You have already used this coupon.');
    }
    return coupon;
};

export interface Quote {
    kind: 'new' | 'renew' | 'upgrade';
    package_id: string | null;
    licence_id: string | null;
    term: Term;
    slots: Slots;
    upgrade: { from: string; to: string; qty: number; qr_id: string | null } | null;
    lines: Line[];
    amounts: { list: number; offer_discount: number; coupon_discount: number; taxable: number; tax: number; total: number };
    offer: { name: string; discount: number } | null;
    coupon: { code: string; discount: number } | null;
    coupon_error: string | null;
    coupon_note: string | null;
    tax: ReturnType<typeof taxSnapshot>;
    slab_min: number | null;
    next_slab: { min_qty: number; add: number } | null;
}

/**
 * Computes a price. Order of operations is fixed: list price, automatic offer, coupon, tax.
 * The browser never supplies a price. `userId` is required for renewals and upgrades.
 */
export const buildQuote = async (input: CartInput, userId?: string): Promise<Quote> => {
    const settings = await getSettings();
    const book = priceBook(settings);
    const kind = input.kind === 'renew' || input.kind === 'upgrade' ? input.kind : 'new';

    let term: Term;
    let slots: Slots;
    let lines: Line[] = [];
    let list = 0;
    let slabMin: number | null = null;
    let nextSlab: Quote['next_slab'] = null;
    let packageId: string | null = null;
    let packageDiscounted = false;
    let licenceId: string | null = null;
    let upgrade: Quote['upgrade'] = null;

    if (kind === 'new' && input.package_id) {
        if (!mongoose.isValidObjectId(input.package_id)) throw new HttpError('Package not found.', 404);
        const pkg = await SmartPackage.findOne({ _id: input.package_id as string, active: true });
        if (!pkg) throw new HttpError('That package is no longer available.', 404);
        term = findTerm(settings, pkg.term_key);
        slots = plainSlots(pkg.slots);
        const pricing = packagePricing(book, pkg, term);
        if (!pricing) throw new HttpError('That package cannot be priced right now.');
        list = pricing.price;
        packageDiscounted = pricing.compare_at !== null && pricing.compare_at > pricing.price;
        packageId = String(pkg._id);
        lines = [{ label: `${pkg.name} · ${term.label}`, level: null, qty: 1, unit_price: list, amount: list }];
    } else if (kind === 'new') {
        term = findTerm(settings, input.term_key);
        slots = readSlots(input.slots, MAX_ONLINE_QUANTITY);
        const grid = gridPrice(book, slots, term);
        ({ lines, slab_min: slabMin } = grid);
        list = grid.total;
        const higher = [...book.slab_minimums].sort((a, b) => a - b).find((m) => m > totalQty(slots));
        if (higher) nextSlab = { min_qty: higher, add: higher - totalQty(slots) };
    } else {
        if (!userId) throw new HttpError('Sign in to continue.', 401);
        const licence = await ownedLicence(userId, input.licence_id);
        licenceId = String(licence._id);
        slots = plainSlots(licence.slots);
        const current = plainTerm(licence.term);

        if (kind === 'renew') {
            term = input.term_key && input.term_key !== current.key ? findTerm(settings, input.term_key) : current;
            if (term.key === current.key) {
                // Same term: the price originally paid (before offers and coupons), even if the grid has changed.
                list = money(licence.renewal_price);
                lines = [{ label: `Renewal · ${totalQty(slots)} QR · ${term.label}`, level: null, qty: 1, unit_price: list, amount: list }];
            } else {
                const grid = gridPrice(book, slots, term);
                lines = grid.lines.map((l) => ({ ...l, label: `Renewal · ${l.label}` }));
                list = grid.total;
                slabMin = grid.slab_min;
            }
        } else {
            term = current;
            if (licence.expires_at <= new Date()) throw new HttpError('Renew this plan before upgrading a QR.');
            const from = readLevel(input.from);
            const to = readLevel(input.to);
            if (SMART_LEVELS.indexOf(to) <= SMART_LEVELS.indexOf(from)) throw new HttpError('Choose a higher QR type to upgrade to.');
            let qrId: string | null = null;
            let qty = 1;
            if (input.qr_id) {
                if (!mongoose.isValidObjectId(input.qr_id)) throw new HttpError('QR not found.', 404);
                const qr = await SmartCode.findOne({ _id: input.qr_id as string, licence_id: licence._id });
                if (!qr || qr.level !== from) throw new HttpError('QR not found.', 404);
                qrId = String(qr._id);
            } else {
                qty = intIn(input.qty ?? 1, 1, MAX_ONLINE_QUANTITY, 'Quantity');
                // Basic is only spare capacity; scan count and analytics are limited by what is not yet in use.
                const unused = from === 'basic' ? slots.basic || 0 : (slots[from] || 0) - (plainSlots(licence.used)[from] || 0);
                if (qty > unused) throw new HttpError(`You can only upgrade ${unused} ${LEVEL_LABELS[from]} QR code${unused === 1 ? '' : 's'} on this plan.`);
            }
            slabMin = slabFor(book, totalQty(slots));
            const fromPrice = unitPrice(book, slabMin, from, term.key);
            const toPrice = unitPrice(book, slabMin, to, term.key);
            if (fromPrice === null || toPrice === null) throw new HttpError('This upgrade is not available for your term.');
            const diff = money(Math.max(0, toPrice - fromPrice));
            list = money(diff * qty);
            upgrade = { from, to, qty, qr_id: qrId };
            lines = [{ label: `Upgrade ${LEVEL_LABELS[from]} → ${LEVEL_LABELS[to]}`, level: to, qty, unit_price: diff, amount: list }];
        }
    }

    // Automatic offer (new purchases only): the best matching one.
    let offer: Quote['offer'] = null;
    if (kind === 'new') {
        for (const o of settings.auto_offers as any[]) {
            if (!o.active || totalQty(slots) < o.min_qty) continue;
            if (o.term_keys.length && !o.term_keys.includes(term.key)) continue;
            const discount = discountOf(o.type, o.value, list);
            if (discount > 0 && (!offer || discount > offer.discount)) offer = { name: o.name, discount };
        }
    }

    let coupon: Quote['coupon'] = null;
    let couponError: string | null = null;
    let couponNote: string | null = null;
    const rawCode = typeof input.coupon_code === 'string' ? input.coupon_code.trim() : '';
    if (rawCode) {
        try {
            const found = await checkCoupon(rawCode, {
                userId, kind, isPackage: !!packageId, packageDiscounted, termKey: term.key, list,
            });
            const base = found.stackable ? money(list - (offer?.discount ?? 0)) : list;
            const discount = discountOf(found.type, found.value, base, found.max_discount);
            if (!found.stackable && offer) {
                // Cannot be combined: whichever saves the customer more wins.
                if (discount > offer.discount) {
                    offer = null;
                    coupon = { code: found.code, discount };
                    couponNote = 'This coupon saves more than the current offer, so it replaces it.';
                } else {
                    couponNote = `The current offer saves more, so ${found.code} was not applied. They cannot be combined.`;
                }
            } else {
                coupon = { code: found.code, discount };
            }
        } catch (error) {
            if (!(error instanceof HttpError)) throw error;
            couponError = error.message;
        }
    }

    const tax = taxSnapshot(settings);
    const afterDiscounts = money(Math.max(0, list - (offer?.discount ?? 0) - (coupon?.discount ?? 0)));
    const taxed = applyTax(afterDiscounts, tax);

    return {
        kind,
        package_id: packageId,
        licence_id: licenceId,
        term,
        slots,
        upgrade,
        lines,
        amounts: {
            list,
            offer_discount: offer?.discount ?? 0,
            coupon_discount: coupon?.discount ?? 0,
            ...taxed,
        },
        offer,
        coupon,
        coupon_error: couponError,
        coupon_note: couponNote,
        tax,
        slab_min: slabMin,
        next_slab: nextSlab,
    };
};
