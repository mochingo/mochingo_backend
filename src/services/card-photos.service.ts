/**
 * Removing a template's photos for good: from the card's saved settings AND from Cloudinary. A photo can be shared
 * (the customer reused it in another template, or it is the profile photo or a showcase picture), so a file is only
 * deleted from Cloudinary when nothing else on the card still points to it.
 */
import CardProfile, { ICardProfile } from '../models/CardProfile.js';
import CardShowcaseItem from '../models/CardShowcaseItem.js';
import cloudinary from '../utils/cloudinary.util.js';
import { isTemplateKey } from '../config/card-studio.config.js';
import { HttpError } from '../utils/smart-qr.util.js';

type SavedSettings = { images?: Record<string, string>; links?: Array<Record<string, unknown>> };

const publicIdOf = (url: string, token: string): string | null => {
    const m = /\/(mochingo\/cards\/[^/]+\/[^/.]+)\.[a-z0-9]+$/i.exec(url);
    return m && m[1].toLowerCase().startsWith(`mochingo/cards/${token}/`) ? m[1] : null;
};

const photosOf = (s: SavedSettings | undefined): string[] => [
    ...Object.values(s?.images ?? {}),
    ...(s?.links ?? []).map((l) => l.image).filter((v): v is string => typeof v === 'string' && v.length > 0),
];

export const discardTemplatePhotos = async (userId: string, token: string, templateKey: unknown, extra: unknown) => {
    const card: ICardProfile | null = await CardProfile.findOne({ qr_token: String(token).toLowerCase() });
    if (!card || String(card.owner_id) !== String(userId)) throw new HttpError('Card not found.', 404);
    if (!isTemplateKey(templateKey)) throw new HttpError('Unknown template.');
    if ((card.template_key || 'classic') === templateKey) {
        throw new HttpError('This template is live on your card right now, so its photos cannot be deleted. Publish another template first.', 409);
    }
    const all = (card.template_settings ?? {}) as Record<string, SavedSettings>;
    const mine = all[templateKey];
    // Photos uploaded in the editor but not saved yet are accepted too, only if they are this card's own files.
    const unsaved = (Array.isArray(extra) ? extra : []).filter((u): u is string => typeof u === 'string' && publicIdOf(u, card.qr_token) !== null).slice(0, 40);
    const targets = [...new Set([...photosOf(mine), ...unsaved])];

    if (mine) {
        const links = (mine.links ?? []).map((l) => { const { image: _image, ...rest } = l; return rest; });
        await CardProfile.updateOne({ _id: card._id }, { $set: { [`template_settings.${templateKey}.images`]: {}, [`template_settings.${templateKey}.links`]: links } });
    }

    // Everything on the card that may still use a file after this template lets go of its own.
    const stillUsed = new Set<string>();
    for (const [key, s] of Object.entries(all)) if (key !== templateKey) photosOf(s).forEach((u) => stillUsed.add(u));
    if (card.photo_url) stillUsed.add(card.photo_url);
    (await CardShowcaseItem.find({ card_id: card._id }, { images: 1 })).forEach((i) => i.images.forEach((u) => stillUsed.add(u)));

    let deletedFiles = 0;
    for (const url of targets) {
        if (stillUsed.has(url)) continue;
        const id = publicIdOf(url, card.qr_token);
        if (!id) continue;
        try {
            const res = await cloudinary.uploader.destroy(id, { resource_type: 'image' });
            if (res?.result === 'ok') deletedFiles += 1;
        } catch (err) {
            console.error('Cloudinary delete failed:', err);
        }
    }
    return { template_key: templateKey, removed: targets.length, deleted_files: deletedFiles };
};
