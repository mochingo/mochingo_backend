/**
 * The showcase engine: menu items, projects, collection pieces... for every premium template, one model and one set of
 * rules. Items belong to one card AND one template. Ownership, subscription validity and limits are enforced here.
 */
import mongoose from 'mongoose';
import CardProfile, { ICardProfile } from '../models/CardProfile.js';
import CardShowcaseItem, { ICardShowcaseItem } from '../models/CardShowcaseItem.js';
import { CARD_LIMITS, DEFAULT_TEMPLATE_KEY, getTemplateDefinition, isRendererReady, isTemplateKey, showcasePagesPublished, type CardTemplateDefinition } from '../config/card-studio.config.js';
import { HttpError } from '../utils/smart-qr.util.js';
import { whatsappUrl } from '../utils/phone.util.js';
import { assertCanUseTemplate, resolveTemplateAvailability } from './card-subscription.service.js';
import { cleanImageUrl, cleanUrl, isPlainObject, publicDesign } from './card-design.service.js';

export const SHOWCASE_FIELD_MAX = { title: 80, description: 1000, category: 40, price: 30, enquiry_label: 40 };

// ─── Owner side ──────────────────────────────────────────────────────────────

const ownedCard = async (userId: string, token: string): Promise<ICardProfile> => {
    const card = await CardProfile.findOne({ qr_token: String(token).toLowerCase() });
    if (!card || String(card.owner_id) !== String(userId)) throw new HttpError('Card not found.', 404);
    return card;
};

const showcaseTemplate = (key: unknown): CardTemplateDefinition => {
    if (!isTemplateKey(key)) throw new HttpError('Unknown template.');
    const def = getTemplateDefinition(key)!;
    if (!def.showcase) throw new HttpError(`The ${def.name} template has no showcase.`);
    return def;
};

/** Changing a showcase needs the same valid access as customising the template, and a card that is not blocked. */
const assertCanEdit = async (userId: string, card: ICardProfile, def: CardTemplateDefinition) => {
    if (card.is_blocked || card.is_active === false) throw new HttpError('This card is not active.', 403);
    await assertCanUseTemplate(userId, def.key);
};

const objectId = (id: string): mongoose.Types.ObjectId => {
    if (!mongoose.isValidObjectId(id)) throw new HttpError('Item not found.', 404);
    return new mongoose.Types.ObjectId(id);
};

const ordered = { featured: -1, sort_order: 1, created_at: 1 } as const;

export const itemDto = (i: ICardShowcaseItem) => ({
    id: String(i._id),
    title: i.title,
    description: i.description,
    category: i.category,
    link_id: i.link_id ?? '',
    price: i.price,
    images: i.images,
    featured: i.featured,
    visible: i.visible,
    enquiry_label: i.enquiry_label,
    enquiry_url: i.enquiry_url,
    sort_order: i.sort_order,
});

const limitsDto = () => ({ max_items: CARD_LIMITS.showcaseItemsPerCardTemplate, max_images: CARD_LIMITS.imagesPerShowcaseItem, ...SHOWCASE_FIELD_MAX });

/** The owner's items for one template (hidden ones included). Reading needs ownership only, so content is never lost while expired. */
export const listOwnerShowcase = async (userId: string, token: string, templateKey: unknown) => {
    const card = await ownedCard(userId, token);
    const def = showcaseTemplate(templateKey);
    const items = await CardShowcaseItem.find({ card_id: card._id, template_key: def.key }).sort(ordered);
    return { template_key: def.key, label: def.showcase!.label, detail_label: def.showcase!.detail_label, default_cta: def.showcase!.default_cta, limits: limitsDto(), items: items.map(itemDto) };
};

const text = (v: unknown, label: string, max: number, required = false): string => {
    if (v === undefined || v === null) {
        if (required) throw new HttpError(`${label} is required.`);
        return '';
    }
    if (typeof v !== 'string') throw new HttpError(`${label} must be text.`);
    const t = v.trim();
    if (required && !t) throw new HttpError(`${label} is required.`);
    if (t.length > max) throw new HttpError(`${label} can be at most ${max} characters.`);
    return t;
};

/** Validates the fields present in `input` (all of them when creating). */
const cleanItem = (input: unknown, token: string, current?: ICardShowcaseItem) => {
    if (!isPlainObject(input)) throw new HttpError('Invalid item.');
    const out: Partial<ICardShowcaseItem> = {};
    const has = (k: string) => input[k] !== undefined;
    if (!current || has('title')) out.title = text(input.title, 'The title', SHOWCASE_FIELD_MAX.title, true);
    if (has('description')) out.description = text(input.description, 'The description', SHOWCASE_FIELD_MAX.description);
    if (has('category')) out.category = text(input.category, 'The category', SHOWCASE_FIELD_MAX.category);
    if (has('link_id')) {
        const id = typeof input.link_id === 'string' ? input.link_id.trim() : '';
        if (id && !/^[a-zA-Z0-9_-]{4,40}$/.test(id)) throw new HttpError('Choose one of your buttons for this item.');
        out.link_id = id;
    }
    if (has('price')) out.price = text(input.price, 'The price', SHOWCASE_FIELD_MAX.price);
    if (has('enquiry_label')) out.enquiry_label = text(input.enquiry_label, 'The button text', SHOWCASE_FIELD_MAX.enquiry_label);
    if (has('enquiry_url')) {
        const raw = typeof input.enquiry_url === 'string' ? input.enquiry_url.trim() : input.enquiry_url;
        out.enquiry_url = raw ? cleanUrl(raw, 'The enquiry address') : '';
    }
    if (has('featured')) out.featured = input.featured === true;
    if (has('visible')) out.visible = input.visible === true;
    if (has('images')) {
        if (!Array.isArray(input.images)) throw new HttpError('Photos must be a list.');
        if (input.images.length > CARD_LIMITS.imagesPerShowcaseItem) throw new HttpError(`An item can have up to ${CARD_LIMITS.imagesPerShowcaseItem} photos.`);
        const seen = new Set<string>();
        out.images = input.images.map((u) => cleanImageUrl(u, token, current?.images.find((c) => c === u)));
        out.images = out.images.filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
    }
    return out;
};

export const createShowcaseItem = async (userId: string, token: string, body: Record<string, unknown>) => {
    const card = await ownedCard(userId, token);
    const def = showcaseTemplate(body?.template_key);
    await assertCanEdit(userId, card, def);
    const fields = cleanItem(body, card.qr_token);
    const count = await CardShowcaseItem.countDocuments({ card_id: card._id, template_key: def.key });
    if (count >= CARD_LIMITS.showcaseItemsPerCardTemplate) {
        throw new HttpError(`You can add up to ${CARD_LIMITS.showcaseItemsPerCardTemplate} items to your ${def.showcase!.label.toLowerCase()}.`, 400);
    }
    const last = await CardShowcaseItem.findOne({ card_id: card._id, template_key: def.key }).sort({ sort_order: -1 });
    const item = await CardShowcaseItem.create({
        visible: true,
        featured: false,
        ...fields,
        card_id: card._id,
        qr_token: card.qr_token,
        owner_id: card.owner_id,
        template_key: def.key,
        sort_order: (last?.sort_order ?? -1) + 1,
    });
    return itemDto(item);
};

const ownedItem = async (card: ICardProfile, id: string) => {
    const item = await CardShowcaseItem.findOne({ _id: objectId(id), card_id: card._id });
    if (!item) throw new HttpError('Item not found.', 404);
    return item;
};

export const updateShowcaseItem = async (userId: string, token: string, id: string, body: Record<string, unknown>) => {
    const card = await ownedCard(userId, token);
    const item = await ownedItem(card, id);
    await assertCanEdit(userId, card, showcaseTemplate(item.template_key));
    const fields = cleanItem(body, card.qr_token, item);
    if (!Object.keys(fields).length) throw new HttpError('Nothing to change.');
    item.set(fields);
    await item.save();
    return itemDto(item);
};

export const deleteShowcaseItem = async (userId: string, token: string, id: string) => {
    const card = await ownedCard(userId, token);
    const item = await ownedItem(card, id);
    await assertCanEdit(userId, card, showcaseTemplate(item.template_key));
    await item.deleteOne();
    return { deleted: true };
};

/** The new manual order of ALL of a template's items. Anything missing or foreign is refused, so the list can never lose an item. */
export const reorderShowcase = async (userId: string, token: string, body: Record<string, unknown>) => {
    const card = await ownedCard(userId, token);
    const def = showcaseTemplate(body?.template_key);
    await assertCanEdit(userId, card, def);
    if (!Array.isArray(body.ids)) throw new HttpError('Send the items in their new order.');
    const items = await CardShowcaseItem.find({ card_id: card._id, template_key: def.key }, { _id: 1 });
    const known = new Set(items.map((i) => String(i._id)));
    const ids = body.ids.map(String);
    if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some((i) => !known.has(i))) throw new HttpError('The list of items does not match your showcase. Reload and try again.');
    await CardShowcaseItem.bulkWrite(ids.map((id, index) => ({ updateOne: { filter: { _id: new mongoose.Types.ObjectId(id) }, update: { $set: { sort_order: index } } } })));
    return listOwnerShowcase(userId, token, def.key);
};

// ─── Public side ─────────────────────────────────────────────────────────────

/** How many items a visitor could open: drives whether the card shows a link to the showcase at all. */
export const visibleShowcaseCount = async (card: Pick<ICardProfile, '_id' | 'template_key'>): Promise<number> => {
    const key = card.template_key || DEFAULT_TEMPLATE_KEY;
    if (!showcasePagesPublished(key)) return 0;
    return CardShowcaseItem.countDocuments({ card_id: card._id, template_key: key, visible: true });
};

/**
 * The card, only if a visitor may see it RIGHT NOW: not blocked, not expired, template released and its subscription
 * active. Anything else is "not available" (null): showcase pages never exist for a card that is not live.
 */
const liveShowcaseCard = async (token: string): Promise<{ card: ICardProfile; def: CardTemplateDefinition } | null> => {
    const card = await CardProfile.findOne({ qr_token: String(token).toLowerCase() });
    if (!card) return null;
    const key = card.template_key || DEFAULT_TEMPLATE_KEY;
    const def = getTemplateDefinition(key);
    if (!def || !def.showcase || !isRendererReady(key)) return null;
    if (card.is_blocked || card.is_active === false) return null;
    if (card.expires_at && Date.now() > new Date(card.expires_at).getTime()) return null;
    const availability = await resolveTemplateAvailability(String(card.owner_id), key);
    if (!availability.available) return null;
    return { card, def };
};

const publicItem = (i: ICardShowcaseItem, card: ICardProfile, def: CardTemplateDefinition, options: Record<string, unknown>) => {
    const label = i.enquiry_label || (options.cta_label as string) || def.showcase!.default_cta;
    const explicit = i.enquiry_url || (options.cta_url as string) || '';
    // With no address set anywhere, the button opens a WhatsApp chat on the card's phone number (about this item).
    const url = explicit || whatsappUrl(card.mobile_number, `Hi, I'm interested in ${i.title}`) || '';
    return {
        id: String(i._id),
        title: i.title,
        description: i.description,
        category: i.category,
        link_id: i.link_id ?? '',
        price: i.price,
        images: i.images,
        featured: i.featured,
        cta: url ? { label, url } : null,
    };
};

const pageCta = (card: ICardProfile, def: CardTemplateDefinition, options: Record<string, unknown>) => {
    if (options.cta_show === 'hide') return null;
    const url = (options.cta_url as string) || whatsappUrl(card.mobile_number) || '';
    return url ? { label: (options.cta_label as string) || def.showcase!.default_cta, url } : null;
};

const publicHeader = (card: ICardProfile, def: CardTemplateDefinition, options: Record<string, unknown>) => ({
    cta: pageCta(card, def, options),
    template_key: def.key,
    card: { qr_token: card.qr_token, name: card.name ?? '', role: card.role ?? '', location: card.location ?? '', photo_url: card.photo_url ?? null },
    design: publicDesign(card, 1),
    showcase: { title: (options.showcase_title as string) || def.showcase!.label, label: def.showcase!.label },
});

/** Items of a photo button: its own plus the ones not tied to any button. With no button given, everything visible. */
const forLink = (link: unknown) => {
    const id = typeof link === 'string' ? link.trim() : '';
    return /^[a-zA-Z0-9_-]{4,40}$/.test(id) ? { $or: [{ link_id: id }, { link_id: '' }, { link_id: { $exists: false } }] } : {};
};

/** The visitor's list: only visible items of the template that is published right now (of one button when `link` is given). Null = not available. */
export const getPublicShowcase = async (token: string, link?: unknown) => {
    const live = await liveShowcaseCard(token);
    if (!live) return null;
    const { card, def } = live;
    const items = await CardShowcaseItem.find({ card_id: card._id, template_key: def.key, visible: true, ...forLink(link) }).sort(ordered);
    const options = publicDesign(card).options as Record<string, unknown>;
    return { ...publicHeader(card, def, options), items: items.map((i) => publicItem(i, card, def, options)) };
};

export const getPublicShowcaseItem = async (token: string, id: string, link?: unknown) => {
    const live = await liveShowcaseCard(token);
    if (!live || !mongoose.isValidObjectId(id)) return null;
    const { card, def } = live;
    const items = await CardShowcaseItem.find({ card_id: card._id, template_key: def.key, visible: true, ...forLink(link) }).sort(ordered);
    const index = items.findIndex((i) => String(i._id) === id);
    if (index < 0) return null;
    const options = publicDesign(card).options as Record<string, unknown>;
    return {
        ...publicHeader(card, def, options),
        item: publicItem(items[index], card, def, options),
        position: { index: index + 1, total: items.length },
        previous_id: index > 0 ? String(items[index - 1]._id) : null,
        next_id: index < items.length - 1 ? String(items[index + 1]._id) : null,
    };
};
