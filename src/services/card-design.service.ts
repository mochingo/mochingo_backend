/**
 * The customer's view of Card Studio: the template catalogue, their subscriptions and the design of their cards.
 * Ownership and subscription rules are enforced here, on the server, whatever the frontend shows.
 */
import CardProfile, { ICardProfile } from '../models/CardProfile.js';
import CardTemplate from '../models/CardTemplate.js';
import CardTemplateSubscription from '../models/CardTemplateSubscription.js';
import { uploadToCloudinary } from '../utils/cloudinary.util.js';
import { contrastRatio } from '../utils/colour.util.js';
import {
    CARD_LIMITS,
    LINK_ICONS,
    LINK_LABEL_MAX,
    LINK_URL_MAX,
    MAX_CUSTOM_LINKS,
    MIN_TEXT_CONTRAST,
    showcasePagesPublished,
    type CardTemplateDefinition,
    type CardTemplateKey,
    CARD_TEMPLATES,
    DEFAULT_TEMPLATE_KEY,
    THEME_COLOUR_KEYS,
    dummyCardPaymentsEnabled,
    getTemplateDefinition,
    isRendererReady,
    isTemplateKey,
} from '../config/card-studio.config.js';
import { HttpError } from '../utils/smart-qr.util.js';
import { activeProvider } from '../payments/index.js';
import {
    assertCanUseTemplate,
    ensureTemplatesSeeded,
    resolveTemplateAvailability,
    subscriptionDto,
} from './card-subscription.service.js';

// ─── Catalogue ───────────────────────────────────────────────────────────────

/** Templates for the gallery. With a user id, each premium template also carries that user's subscription. */
export const listCatalog = async (userId?: string) => {
    await ensureTemplatesSeeded();
    const [rows, subs] = await Promise.all([
        CardTemplate.find({ key: { $in: CARD_TEMPLATES.map((d) => d.key) } }).sort({ sort_order: 1 }),
        userId ? CardTemplateSubscription.find({ user_id: userId }) : Promise.resolve([]),
    ]);
    const subByKey = new Map(subs.map((s) => [s.template_key, subscriptionDto(s)]));
    const provider = activeProvider();

    return {
        online_payments_available: Boolean(provider),
        /** Tells the frontend to show the "simulate payment" dialog. Always false in production. */
        dummy_payments: dummyCardPaymentsEnabled(),
        limits: CARD_LIMITS,
        link_rules: { max_links: MAX_CUSTOM_LINKS, label_max: LINK_LABEL_MAX, url_max: LINK_URL_MAX, icons: LINK_ICONS, showcase_published_templates: CARD_TEMPLATES.filter((t) => showcasePagesPublished(t.key)).map((t) => t.key) },
        templates: rows.map((t) => {
            const def = CARD_TEMPLATES.find((d) => d.key === t.key);
            return {
                key: t.key,
                name: t.name,
                tier: t.tier,
                description: t.description,
                price: t.price,
                currency: t.currency,
                subscription_days: t.subscription_days,
                is_enabled: t.is_enabled,
                /** Can be bought or renewed online right now. */
                purchasable: t.tier === 'premium' && t.is_enabled && t.price > 0 && Boolean(provider),
                renderer_ready: def?.rendererReady ?? false,
                theme_keys: def?.themeKeys ?? [],
                default_theme: def?.defaultTheme ?? {},
                presets: def?.presets ?? {},
                image_slots: def?.imageSlots ?? [],
                option_fields: def?.optionFields ?? [],
                link_images: def?.linkImages ?? false,
                palette: def?.palette ?? [],
                capabilities: def?.capabilities ?? [],
                showcase: def?.showcase ?? null,
                subscription: subByKey.get(t.key) ?? null,
            };
        }),
    };
};

// ─── Cards and design ────────────────────────────────────────────────────────

const HEX = /^#[0-9a-fA-F]{6}$/;

const ownedCard = async (userId: string, token: string): Promise<ICardProfile> => {
    const card = await CardProfile.findOne({ qr_token: String(token).toLowerCase() });
    // The same answer for "no such card" and "someone else's card", so tokens cannot be probed.
    if (!card || String(card.owner_id) !== String(userId)) throw new HttpError('Card not found.', 404);
    return card;
};

/** Keeps only valid colours for the keys this template supports. An empty value resets that colour. */
const cleanTheme = (templateKey: string, input: unknown): Record<string, string | null> => {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new HttpError('Theme must be an object.');
    const def = getTemplateDefinition(templateKey)!;
    const out: Record<string, string | null> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
        if (!(THEME_COLOUR_KEYS as readonly string[]).includes(key) || !def.themeKeys.includes(key as any)) {
            throw new HttpError(`The ${def.name} template does not support the "${key}" colour.`);
        }
        if (value === '' || value === null) {
            out[key] = null;
            continue;
        }
        if (typeof value !== 'string' || !HEX.test(value)) throw new HttpError('Colours must look like #5B2FD0.');
        out[key] = value.toUpperCase();
    }
    return out;
};

// ─── Validation of what a customer may store for a template ─────────────────

type Settings = { theme?: Record<string, string>; images?: Record<string, string>; options?: Record<string, unknown>; links?: StoredLink[] };

/** How a button's text looks on templates with photo buttons. Anything left out keeps the template's own look. */
export const TEXT_FONTS = ['serif', 'sans', 'script', 'display', 'lora', 'montserrat', 'poppins', 'oswald', 'anton', 'vibes'] as const;
export const TEXT_WEIGHTS = ['regular', 'bold'] as const;
export const TEXT_H = ['left', 'center', 'right'] as const;
export const TEXT_V = ['top', 'middle', 'bottom'] as const;
export const TEXT_SIZES = ['small', 'medium', 'large'] as const;
export interface LinkTextStyle { font?: (typeof TEXT_FONTS)[number]; weight?: (typeof TEXT_WEIGHTS)[number]; color?: string; h?: (typeof TEXT_H)[number]; v?: (typeof TEXT_V)[number]; size?: (typeof TEXT_SIZES)[number] }

const cleanTextStyle = (raw: unknown, label: string): LinkTextStyle | undefined => {
    if (raw === undefined || raw === null) return undefined;
    if (!isPlainObject(raw)) throw new HttpError(`The text style of "${label}" is not valid.`);
    const out: LinkTextStyle = {};
    const pick = <T extends string>(key: string, list: readonly T[]): T | undefined => {
        const v = raw[key];
        if (v === undefined || v === null || v === '') return undefined;
        if (typeof v !== 'string' || !(list as readonly string[]).includes(v)) throw new HttpError(`The text ${key === 'h' ? 'position' : key === 'v' ? 'height' : key} of "${label}" is not valid.`);
        return v as T;
    };
    const font = pick('font', TEXT_FONTS); if (font) out.font = font;
    const h = pick('h', TEXT_H); if (h) out.h = h;
    const v = pick('v', TEXT_V); if (v) out.v = v;
    const size = pick('size', TEXT_SIZES); if (size) out.size = size;
    const weight = pick('weight', TEXT_WEIGHTS); if (weight) out.weight = weight;
    if (raw.color !== undefined && raw.color !== null && raw.color !== '') {
        if (typeof raw.color !== 'string' || !HEX.test(raw.color)) throw new HttpError('Text colours must look like #FFFFFF.');
        out.color = raw.color.toUpperCase();
    }
    return Object.keys(out).length ? out : undefined;
};

export interface StoredLink {
    id: string;
    label: string;
    icon: (typeof LINK_ICONS)[number];
    kind: 'external' | 'showcase';
    url: string;
    visible: boolean;
    image?: string;
    text_style?: LinkTextStyle;
}

export const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Only web, phone and e-mail links are allowed (no javascript: or data: addresses), and a web address needs a real host. */
export const cleanUrl = (raw: unknown, what = 'Link address'): string => {
    if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(`${what} is required.`);
    let value = raw.trim();
    if (value.length > LINK_URL_MAX) throw new HttpError(`${what} is too long.`);
    if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = `https://${value}`;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new HttpError(`${what} does not look right.`);
    }
    if (!['https:', 'http:', 'tel:', 'mailto:'].includes(url.protocol)) throw new HttpError(`${what} must start with https://, tel: or mailto:.`);
    if (url.protocol.startsWith('http')) {
        const host = url.hostname;
        const labels = host.split('.');
        // `localhost` is accepted only outside production so addresses can be tried while developing.
        const devHost = process.env.NODE_ENV !== 'production' && host === 'localhost';
        if (!devHost && (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) || /^\d+$/.test(labels[labels.length - 1]))) throw new HttpError(`${what} does not look right. Use a full web address such as https://example.com.`);
    } else if (value.length < 8) {
        throw new HttpError(`${what} does not look right.`);
    }
    return value;
};

/** A customer photo is accepted only if it was uploaded for this card (or is the value already saved). */
export const cleanImageUrl = (value: unknown, token: string, current?: string): string => {
    if (typeof value !== 'string') throw new HttpError('Invalid photo.');
    if (current && value === current) return value;
    if (value.startsWith('https://res.cloudinary.com/') && value.includes(`/mochingo/cards/${token}/`)) return value;
    throw new HttpError('Please upload the photo again.');
};

const cleanImages = (def: CardTemplateDefinition, input: unknown, token: string, saved: Record<string, string>) => {
    if (!isPlainObject(input)) throw new HttpError('Photos must be an object.');
    const next = { ...saved };
    for (const [slot, value] of Object.entries(input)) {
        if (!def.imageSlots.some((s) => s.key === slot)) throw new HttpError(`The ${def.name} template has no "${slot}" photo.`);
        if (value === null || value === '') delete next[slot];
        else next[slot] = cleanImageUrl(value, token, saved[slot]);
    }
    return next;
};

const cleanOptions = (def: CardTemplateDefinition, input: unknown, saved: Record<string, unknown>) => {
    if (!isPlainObject(input)) throw new HttpError('Options must be an object.');
    const next = { ...saved };
    for (const [key, value] of Object.entries(input)) {
        const field = def.optionFields.find((f) => f.key === key);
        if (!field) throw new HttpError(`The ${def.name} template has no "${key}" setting.`);
        if (value === null || value === '') {
            delete next[key];
            continue;
        }
        switch (field.type) {
            case 'text': {
                if (typeof value !== 'string') throw new HttpError(`${field.label} must be text.`);
                const text = value.trim();
                if (text.length > field.max) throw new HttpError(`${field.label} can be at most ${field.max} characters.`);
                if (field.format === 'hex' && !HEX.test(text)) throw new HttpError(`${field.label} must be a colour like #1A2B3C.`);
                next[key] = field.format === 'url' ? cleanUrl(text, field.label) : field.format === 'hex' ? text.toUpperCase() : text;
                break;
            }
            case 'select':
                if (typeof value !== 'string' || !field.choices.some((c) => c.value === value)) throw new HttpError(`Choose a valid ${field.label.toLowerCase()}.`);
                next[key] = value;
                break;
            case 'multiselect':
                if (!Array.isArray(value) || value.some((v) => !field.choices.some((c) => c.value === v))) throw new HttpError(`Choose valid ${field.label.toLowerCase()}.`);
                next[key] = [...new Set(value as string[])];
                break;
            case 'stats': {
                if (!Array.isArray(value) || value.length > field.maxItems) throw new HttpError(`You can add up to ${field.maxItems} numbers.`);
                next[key] = value.map((row) => {
                    if (!isPlainObject(row)) throw new HttpError('Each number needs a value and a label.');
                    const v = String(row.value ?? '').trim();
                    const l = String(row.label ?? '').trim();
                    if (!v || !l) throw new HttpError('Each number needs a value and a label.');
                    if (v.length > field.valueMax) throw new HttpError(`A value can be at most ${field.valueMax} characters.`);
                    if (l.length > field.labelMax) throw new HttpError(`A label can be at most ${field.labelMax} characters.`);
                    return { value: v, label: l };
                });
                break;
            }
        }
    }
    return next;
};

const cleanLinks = (def: CardTemplateDefinition, input: unknown, token: string, saved: StoredLink[]): StoredLink[] => {
    if (!def.capabilities.includes('custom_links')) throw new HttpError(`The ${def.name} template does not have custom links.`);
    if (!Array.isArray(input)) throw new HttpError('Links must be a list.');
    if (input.length > MAX_CUSTOM_LINKS) throw new HttpError(`You can add up to ${MAX_CUSTOM_LINKS} links.`);
    const seen = new Set<string>();
    return input.map((raw, i) => {
        if (!isPlainObject(raw)) throw new HttpError('Invalid link.');
        const label = typeof raw.label === 'string' ? raw.label.trim() : '';
        if (!label) throw new HttpError(`Link ${i + 1} needs a label.`);
        if (label.length > LINK_LABEL_MAX) throw new HttpError(`A link label can be at most ${LINK_LABEL_MAX} characters.`);
        if (!(LINK_ICONS as readonly string[]).includes(String(raw.icon))) throw new HttpError(`Choose a valid icon for "${label}".`);
        const kind = raw.kind === 'showcase' ? 'showcase' : 'external';
        if (raw.kind !== undefined && raw.kind !== 'external' && raw.kind !== 'showcase') throw new HttpError('Invalid link type.');
        if (kind === 'showcase' && !def.capabilities.includes('showcase')) throw new HttpError(`The ${def.name} template has no showcase page.`);
        let id = typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{4,40}$/.test(raw.id) ? raw.id : `l${Date.now().toString(36)}${i}${Math.random().toString(36).slice(2, 6)}`;
        while (seen.has(id)) id += 'x';
        seen.add(id);
        const old = saved.find((l) => l.id === id);
        const link: StoredLink = {
            id,
            label,
            icon: raw.icon as StoredLink['icon'],
            kind,
            // A showcase link has no address: the page is created for the template's own showcase section.
            url: kind === 'external' ? cleanUrl(raw.url, `The address for "${label}"`) : '',
            visible: raw.visible !== false,
        };
        if (raw.image) {
            if (!def.linkImages) throw new HttpError(`Links on the ${def.name} template cannot have a photo.`);
            link.image = cleanImageUrl(raw.image, token, old?.image);
        }
        if (raw.text_style !== undefined && raw.text_style !== null) {
            if (!def.linkImages) throw new HttpError(`Buttons on the ${def.name} template cannot have a text style.`);
            const style = cleanTextStyle(raw.text_style, label);
            if (style) link.text_style = style;
        }
        return link;
    });
};

const effectiveTheme = (def: CardTemplateDefinition, saved: Record<string, string>) => ({ ...def.defaultTheme, ...saved }) as Record<string, string>;

/** Text must stay readable on the background, whatever colours the customer picks. */
const assertReadable = (def: CardTemplateDefinition, theme: Record<string, string>) => {
    if (!def.themeKeys.includes('text') || !def.themeKeys.includes('background')) return;
    const merged = effectiveTheme(def, theme);
    if (merged.text && merged.background && contrastRatio(merged.text, merged.background) < MIN_TEXT_CONTRAST) {
        throw new HttpError('The text colour is too close to the background colour to read comfortably. Choose colours with more contrast.');
    }
};

export const designDto = (card: ICardProfile) => ({
    /** What the public sees. */
    template_key: card.template_key || DEFAULT_TEMPLATE_KEY,
    /** What the owner has chosen but cannot be published yet (renderer not released). Null when nothing is pending. */
    draft_template_key: card.draft_template_key || null,
    template_settings: (card.template_settings ?? {}) as Record<string, Settings>,
});

/** What a visitor may be sent: this template's colours, photos, options and the links that work today. */
export const publicDesign = (card: ICardProfile, visibleShowcaseItems = 0) => {
    const key = card.template_key || DEFAULT_TEMPLATE_KEY;
    const saved = ((card.template_settings ?? {}) as Record<string, Settings>)[key] ?? {};
    return {
        // The colours actually in use: the template's defaults with the customer's choices on top.
        theme: effectiveTheme(getTemplateDefinition(key)!, saved.theme ?? {}),
        images: saved.images ?? {},
        options: saved.options ?? {},
        // A link to the showcase page is shown only when that page is live (released template) and has something to show.
        // It opens the card's own page, so no address is ever stored for it.
        links: (saved.links ?? [])
            .filter((l) => l.visible && (l.kind === 'external' || (showcasePagesPublished(key) && visibleShowcaseItems > 0)))
            .map((l) => (l.kind === 'showcase' ? { ...l, url: `/card/${card.qr_token}/showcase?link=${l.id}` } : l)),
    };
};

const profileFields = (card: ICardProfile) => ({
    name: card.name ?? '',
    role: card.role ?? '',
    mobile_number: card.mobile_number ?? '',
    email: card.email ?? '',
    website: card.website ?? '',
    instagram: card.instagram ?? '',
    location: card.location ?? '',
    photo_url: card.photo_url ?? null,
});

/** What the editor needs: the card's details, the saved design for every template, and whether the current one is usable. */
export const getOwnerDesign = async (userId: string, token: string) => {
    const card = await ownedCard(userId, token);
    const current = card.template_key || DEFAULT_TEMPLATE_KEY;
    const availability = await resolveTemplateAvailability(userId, current);
    return {
        token: card.qr_token,
        profile: profileFields(card),
        is_expired: card.expires_at ? Date.now() > new Date(card.expires_at).getTime() : false,
        is_blocked: Boolean(card.is_blocked || card.is_active === false),
        ...designDto(card),
        current_template_available: availability.available,
        unavailable_reason: availability.available ? null : availability.reason,
    };
};

/** Validates one template's settings and adds the changes to the update. Nothing is written here. */
const collectSettings = (card: ICardProfile, key: CardTemplateKey, input: Record<string, unknown>, set: Record<string, unknown>) => {
    const def = getTemplateDefinition(key)!;
    const saved = (((card.template_settings ?? {}) as Record<string, Settings>)[key] ?? {}) as Settings;
    if (input.theme !== undefined) {
        const theme = cleanTheme(key, input.theme);
        const next = { ...(saved.theme ?? {}) } as Record<string, string>;
        for (const [k, value] of Object.entries(theme)) {
            if (value === null) delete next[k];
            else next[k] = value;
        }
        assertReadable(def, next);
        set[`template_settings.${key}.theme`] = next;
    }
    if (input.images !== undefined) set[`template_settings.${key}.images`] = cleanImages(def, input.images, card.qr_token, saved.images ?? {});
    if (input.options !== undefined) set[`template_settings.${key}.options`] = cleanOptions(def, input.options, saved.options ?? {});
    if (input.links !== undefined) set[`template_settings.${key}.links`] = cleanLinks(def, input.links, card.qr_token, saved.links ?? []);
};

/**
 * Saves the card's template and what the customer set for it: colours, photos, options and links.
 *  - A premium template needs an ACTIVE subscription, both to switch to it and to keep editing it.
 *  - An expired premium card can only be switched back to Classic by the owner; it never falls back by itself.
 *  - Each template keeps its own settings, so nothing is lost when switching.
 *  - Only what the template declares is accepted; the card's validity dates can never be set from here.
 */
export const saveOwnerDesign = async (userId: string, token: string, body: Record<string, unknown>) => {
    const card = await ownedCard(userId, token);
    const current = card.template_key || DEFAULT_TEMPLATE_KEY;

    const target = body.template_key === undefined ? current : body.template_key;
    if (!isTemplateKey(target)) throw new HttpError('Unknown template.');

    await assertCanUseTemplate(userId, target);

    const set: Record<string, unknown> = {};
    if (body.template_key === undefined) {
        // Only settings are being saved: the template choice (published or draft) stays exactly as it is.
    } else if (isRendererReady(target)) {
        // Publish: the card now shows this template, and any pending draft is cleared. Changing what visitors see
        // always needs the customer's explicit confirmation, so a saved draft is never published by accident.
        if (target !== current) {
            if (body.confirm_publish !== true) throw new HttpError('Please confirm that you want to publish this template on your public card.', 409);
            set.template_key = target;
        }
        if (card.draft_template_key) set.draft_template_key = null;
    } else if (target !== current && target !== (card.draft_template_key || null)) {
        // The renderer is not released: remember the choice, but never publish it and never swap in another design.
        set.draft_template_key = target;
    }

    // Settings can arrive for the selected template (top level) and/or for several templates at once (`configs`), so
    // the editor can save everything the customer touched in one request that succeeds or fails as a whole.
    const jobs: [CardTemplateKey, Record<string, unknown>][] = [];
    if (['theme', 'images', 'options', 'links'].some((k) => body[k] !== undefined)) jobs.push([target, body]);
    if (body.configs !== undefined) {
        if (!isPlainObject(body.configs)) throw new HttpError('Settings must be an object.');
        for (const [key, value] of Object.entries(body.configs)) {
            if (!isTemplateKey(key)) throw new HttpError('Unknown template.');
            if (!isPlainObject(value)) throw new HttpError('Settings must be an object.');
            if (jobs.some(([k]) => k === key)) throw new HttpError('Settings for a template can be sent only once.');
            await assertCanUseTemplate(userId, key);
            jobs.push([key, value]);
        }
    }
    for (const [key, input] of jobs) collectSettings(card, key, input, set);
    const changedSettings = jobs.length > 0;
    if (!Object.keys(set).length && body.template_key === undefined && !changedSettings) throw new HttpError('Nothing to change.');

    const updated = Object.keys(set).length
        ? await CardProfile.findOneAndUpdate({ _id: card._id }, { $set: set }, { new: true })
        : card;
    return { token: card.qr_token, ...designDto(updated!) };
};

const looksLikeImage = (buf: Buffer): boolean =>
    (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
    (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP');

/**
 * Uploads one photo for a card and returns its address. Nothing is attached to the card yet: the editor sends the
 * address back with "Save changes", where it is checked again. The owner, the template's subscription and the
 * photo's place on the template are all checked here, so a photo cannot be uploaded for a template the owner cannot use.
 */
export const uploadCardImage = async (userId: string, token: string, templateKey: string, slot: string, buffer?: Buffer) => {
    const card = await ownedCard(userId, token);
    if (!buffer || !looksLikeImage(buffer)) throw new HttpError('Please choose a JPG, PNG or WebP photo.');

    if (slot === 'profile_photo') {
        await assertCardEditable(card);
    } else {
        if (!isTemplateKey(templateKey)) throw new HttpError('Unknown template.');
        const def = getTemplateDefinition(templateKey)!;
        const ok = def.imageSlots.some((s) => s.key === slot) || (slot === 'link_image' && def.linkImages) || (slot === 'showcase_image' && def.showcase);
        if (!ok) throw new HttpError(`The ${def.name} template has no "${slot}" photo.`);
        await assertCanUseTemplate(userId, templateKey);
    }
    try {
        return { url: await uploadToCloudinary(buffer, `mochingo/cards/${card.qr_token}`) };
    } catch (err) {
        console.error('Card photo upload failed:', err);
        throw new HttpError('We could not upload your photo. Please try again in a moment.', 502);
    }
};

/**
 * Stops edits to a card whose premium template is not usable right now. Called before profile edits too, so an
 * expired premium card cannot be changed or re-published until it is renewed (or the owner switches to Classic).
 */
export const assertCardEditable = async (card: Pick<ICardProfile, 'owner_id' | 'template_key'>): Promise<void> => {
    await assertCanUseTemplate(String(card.owner_id), card.template_key || DEFAULT_TEMPLATE_KEY);
};
