import CardProfile, { ICardProfile } from '../models/CardProfile.js';
import { dynamicQRRepository } from '../repositories/dynamic-qr.repository.js';
import User from '../models/User.js';
import { SetupCardProfileDto } from '../dto/card-profile.dto.js';
import { uploadToCloudinary } from '../utils/cloudinary.util.js';
import { env } from '../config/env.js';
import { DEFAULT_TEMPLATE_KEY, isRendererReady } from '../config/card-studio.config.js';
import { assertCardEditable, publicDesign } from './card-design.service.js';
import { visibleShowcaseCount } from './card-showcase.service.js';
import { resolveTemplateAvailability, subscriptionDto, UnavailableReason } from './card-subscription.service.js';
import CardTemplateSubscription from '../models/CardTemplateSubscription.js';

/** Photos are checked by their first bytes, not by the file name or the type the browser claims. */
const looksLikeImage = (buf: Buffer): boolean =>
    (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) || // JPEG
    (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) || // PNG
    (buf.length > 12 && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP'); // WebP

/**
 * A photo URL from the client is trusted only if it is the one already saved on the card, or an https
 * Cloudinary address. Anything else (data: URIs, other sites) is ignored, so images are never stored inside the
 * database document and a card cannot be pointed at an arbitrary address.
 */
const acceptablePhotoUrl = (candidate: string | undefined, current: string | null | undefined): string | undefined => {
    if (!candidate) return undefined;
    if (current && candidate === current) return candidate;
    return /^https:\/\/res\.cloudinary\.com\//.test(candidate) ? candidate : undefined;
};

// Safely parse FRONTEND_URL — avoids broken strings like "FRONTEND_URL=https:/..."
const getCardFrontendBaseUrl = (): string => {
    const raw = String(env.frontendUrl || 'https://www.mochingo.com').trim();
    try {
        const parsed = new URL(raw);
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return 'https://www.mochingo.com';
    }
};

export interface CardProfileResponse {
    available: true;
    profile: ICardProfile;
    template_key: string;
    /** This template's own saved settings. Other templates' settings are not sent. */
    design: ReturnType<typeof publicDesign>;
    is_expired: boolean;
    is_blocked: boolean;
    expires_at: Date;
    days_left: number;
    support_phone: string;
}

/**
 * Returned instead of the profile when the card's premium template cannot be shown (subscription expired, access
 * revoked...). It carries NO profile data, so nothing private leaks from an unavailable card.
 */
export interface CardUnavailableResponse {
    available: false;
    unavailable_reason: UnavailableReason;
    support_phone: string;
}

const SUPPORT_PHONE = '7012254579';

/** The card as sent to the public: the saved settings of templates the visitor is not looking at are left out. */
const publicProfile = (card: ICardProfile): ICardProfile => {
    const { template_settings, draft_template_key, ...rest } = card.toObject();
    void template_settings;
    void draft_template_key; // a private choice of the owner, not for visitors
    return rest as ICardProfile;
};

const templateFields = async (card: ICardProfile) => {
    const key = card.template_key || DEFAULT_TEMPLATE_KEY;
    return { template_key: key, design: publicDesign(card, await visibleShowcaseCount(card)) };
};

class CardProfileService {
    async setupCardProfile(
        userId: string,
        dto: SetupCardProfileDto,
        imageBuffer?: Buffer,
        imageMimeType: string = 'image/jpeg'
    ): Promise<CardProfileResponse> {
        // 1. Verify QR exists
        const qr = await dynamicQRRepository.findByToken(dto.token);
        if (!qr) {
            throw new Error('QR code not found');
        }

        // 2. Authorization check
        if (qr.status !== 'unassigned') {
            if (qr.owner_id && String(qr.owner_id) !== String(userId)) {
                throw new Error('This QR code is already assigned to someone else.');
            }
        }

        const user = await User.findById(userId);
        if (!user) {
            throw new Error('User not found');
        }

        // 3. Handle the photo. Never store image bytes in the database: if the upload fails, the save fails.
        const existingCard = await CardProfile.findOne({ qr_token: dto.token });
        if (existingCard && String(existingCard.owner_id) === String(userId)) {
            await assertCardEditable(existingCard); // an expired premium card cannot be edited or re-published
        }

        let photo_url: string | undefined = acceptablePhotoUrl(dto.photo_url, existingCard?.photo_url);
        if (imageBuffer) {
            if (!looksLikeImage(imageBuffer)) throw new Error('Please upload a JPG, PNG or WebP photo.');
            try {
                photo_url = await uploadToCloudinary(imageBuffer, 'mochingo/cards');
            } catch (cloudErr) {
                console.error('Card photo upload failed:', cloudErr);
                throw new Error('We could not upload your photo. Please try again in a moment.');
            }
        }
        void imageMimeType;

        const profileData: any = {
            name: dto.name || '',
            role: dto.role || '',
            mobile_number: dto.mobile_number || '',
            email: dto.email || '',
            website: dto.website || '',
            instagram: dto.instagram || '',
            location: dto.location || '',
            owner_id: user._id,
            qr_token: dto.token,
        };

        if (photo_url) {
            profileData.photo_url = photo_url;
        } else if (dto.photo_url === '' && !imageBuffer && existingCard && String(existingCard.owner_id) === String(userId)) {
            // The owner asked to remove the photo (an explicit empty value; leaving the field out keeps it).
            profileData.photo_url = null;
        }

        // 4. Check if card profile already exists
        let cardProfile = await CardProfile.findOne({ qr_token: dto.token });

        if (cardProfile) {
            if (String(cardProfile.owner_id) !== String(userId)) {
                throw new Error('Unauthorized to edit this card profile');
            }
            cardProfile = await CardProfile.findOneAndUpdate(
                { qr_token: dto.token },
                profileData,
                { new: true }
            );
        } else {
            const now = new Date();
            const expiresAt = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000); // 365 days
            profileData.activated_at = now;
            profileData.expires_at = expiresAt;
            profileData.subscription_days = 365;
            profileData.is_active = true;

            cardProfile = await CardProfile.create(profileData);
        }

        // 5. Update Dynamic QR to assigned with card destination
        const frontendBaseUrl = getCardFrontendBaseUrl();
        const redirectUrl = `${frontendBaseUrl}/card/${dto.token}`;

        await dynamicQRRepository.updateById(String(qr._id), {
            status: 'assigned',
            owner_id: user._id,
            manual_redirect_url: redirectUrl,
            assigned_at: qr.assigned_at || new Date(),
        });

        // 6. Update user basic info if not set
        let userDirty = false;
        if (!user.name && dto.name) {
            user.name = dto.name;
            userDirty = true;
        }
        if (!user.mobile_number && dto.mobile_number) {
            user.mobile_number = dto.mobile_number;
            userDirty = true;
        }
        if (userDirty) {
            await user.save();
        }

        const now = new Date();
        const expiresAt = cardProfile!.expires_at;
        const isExpired = expiresAt ? now.getTime() > new Date(expiresAt).getTime() : false;
        const daysLeft = expiresAt
            ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
            : 365;

        return {
            available: true,
            profile: publicProfile(cardProfile!),
            ...(await templateFields(cardProfile!)),
            is_expired: isExpired,
            is_blocked: Boolean(cardProfile!.is_blocked || cardProfile!.is_active === false),
            expires_at: expiresAt,
            days_left: daysLeft,
            support_phone: SUPPORT_PHONE,
        };
    }

    /**
     * The public card, as seen by anyone who scans it. Older cards (no template_key) come back as Classic with the
     * same fields as before, plus the new template fields. A premium card whose subscription is not active comes back
     * as "unavailable" with no profile data at all; the check happens here on every request, so it cannot be skipped.
     */
    async getCardProfileByToken(token: string): Promise<CardProfileResponse | CardUnavailableResponse | null> {
        const card = await CardProfile.findOne({ qr_token: String(token).toLowerCase() }); // tokens are stored in lower case
        if (!card) {
            return null;
        }

        const now = new Date();
        const expiresAt = card.expires_at;
        const isExpired = expiresAt ? now.getTime() > new Date(expiresAt).getTime() : false;
        const isBlocked = Boolean(card.is_blocked || card.is_active === false);
        const daysLeft = expiresAt
            ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
            : 0;

        // Blocked and expired cards keep their existing screens; the template check applies to cards that would otherwise show.
        if (!isBlocked && !isExpired) {
            // A template whose design has not been released is never published, whatever the database says
            // (for example a card edited by hand). It is shown as unavailable, not as a different design.
            if (!isRendererReady(card.template_key || DEFAULT_TEMPLATE_KEY)) {
                return { available: false, unavailable_reason: 'template_unavailable', support_phone: SUPPORT_PHONE };
            }
            const availability = await resolveTemplateAvailability(String(card.owner_id), card.template_key);
            if (!availability.available) {
                return { available: false, unavailable_reason: availability.reason, support_phone: SUPPORT_PHONE };
            }
        }

        return {
            available: true,
            profile: publicProfile(card),
            ...(await templateFields(card)),
            is_expired: isExpired,
            is_blocked: isBlocked,
            expires_at: expiresAt,
            days_left: daysLeft,
            support_phone: SUPPORT_PHONE,
        };
    }

    async getMyCards(userId: string): Promise<any[]> {
        const cards = await CardProfile.find({ owner_id: userId }).sort({ created_at: -1 });
        const subs = await CardTemplateSubscription.find({ user_id: userId });
        const subByKey = new Map(subs.map((s) => [s.template_key, subscriptionDto(s)]));
        const now = new Date();
        return cards.map((card) => {
            const expiresAt = card.expires_at;
            const isExpired = expiresAt ? now.getTime() > new Date(expiresAt).getTime() : false;
            const isBlocked = Boolean(card.is_blocked || card.is_active === false);
            const daysLeft = expiresAt
                ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
                : 0;
            const key = card.template_key || DEFAULT_TEMPLATE_KEY;
            return {
                ...card.toObject(),
                template_key: key,
                template_subscription: key === DEFAULT_TEMPLATE_KEY ? null : subByKey.get(key) ?? null,
                draft_template_key: card.draft_template_key || null,
                draft_template_subscription: card.draft_template_key ? subByKey.get(card.draft_template_key) ?? null : null,
                is_expired: isExpired,
                is_blocked: isBlocked,
                days_left: daysLeft,
                support_phone: SUPPORT_PHONE,
            };
        });
    }

    // ─── Admin Methods ────────────────────────────────────────────────────────

    async listCardsForAdmin(params: {
        page?: number;
        limit?: number;
        search?: string;
        status?: 'all' | 'active' | 'expired' | 'blocked';
    }): Promise<{
        cards: any[];
        total: number;
        page: number;
        limit: number;
        total_pages: number;
        stats: {
            total: number;
            active: number;
            expired: number;
            blocked: number;
        };
    }> {
        const page = Math.max(1, Number(params.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
        const skip = (page - 1) * limit;
        const search = String(params.search || '').trim();
        const status = params.status || 'all';

        const now = new Date();

        // 1. Overall Stats
        const [total, blocked, expired, active] = await Promise.all([
            CardProfile.countDocuments({}),
            CardProfile.countDocuments({ $or: [{ is_blocked: true }, { is_active: false }] }),
            CardProfile.countDocuments({
                expires_at: { $lte: now },
                is_blocked: { $ne: true },
                is_active: { $ne: false },
            }),
            CardProfile.countDocuments({
                expires_at: { $gt: now },
                is_blocked: { $ne: true },
                is_active: { $ne: false },
            }),
        ]);

        // 2. Build Query
        const query: any = {};

        if (search) {
            const safeRegex = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            query.$or = [
                { name: { $regex: safeRegex, $options: 'i' } },
                { role: { $regex: safeRegex, $options: 'i' } },
                { mobile_number: { $regex: safeRegex, $options: 'i' } },
                { email: { $regex: safeRegex, $options: 'i' } },
                { qr_token: { $regex: safeRegex, $options: 'i' } },
                { location: { $regex: safeRegex, $options: 'i' } },
            ];
        }

        if (status === 'active') {
            query.expires_at = { $gt: now };
            query.is_blocked = { $ne: true };
            query.is_active = { $ne: false };
        } else if (status === 'expired') {
            query.expires_at = { $lte: now };
            query.is_blocked = { $ne: true };
            query.is_active = { $ne: false };
        } else if (status === 'blocked') {
            query.$or = [{ is_blocked: true }, { is_active: false }];
        }

        const [records, count] = await Promise.all([
            CardProfile.find(query)
                .populate('owner_id', 'name email mobile_number profile_picture')
                .sort({ created_at: -1 })
                .skip(skip)
                .limit(limit),
            CardProfile.countDocuments(query),
        ]);

        const mappedCards = records.map((card) => {
            const expiresAt = card.expires_at;
            const cardIsExpired = expiresAt ? now.getTime() > new Date(expiresAt).getTime() : false;
            const cardIsBlocked = Boolean(card.is_blocked || card.is_active === false);
            const daysLeft = expiresAt
                ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
                : 0;

            return {
                ...card.toObject(),
                id: String(card._id),
                is_expired: cardIsExpired,
                is_blocked: cardIsBlocked,
                days_left: daysLeft,
            };
        });

        return {
            cards: mappedCards,
            total: count,
            page,
            limit,
            total_pages: Math.ceil(count / limit) || 1,
            stats: {
                total,
                active,
                expired,
                blocked,
            },
        };
    }

    async getCardByIdForAdmin(cardId: string): Promise<any> {
        const card = await CardProfile.findById(cardId).populate(
            'owner_id',
            'name email mobile_number profile_picture'
        );
        if (!card) {
            throw new Error('Card profile not found');
        }
        const now = new Date();
        const expiresAt = card.expires_at;
        const isExpired = expiresAt ? now.getTime() > new Date(expiresAt).getTime() : false;
        const isBlocked = Boolean(card.is_blocked || card.is_active === false);
        const daysLeft = expiresAt
            ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
            : 0;

        return {
            ...card.toObject(),
            id: String(card._id),
            is_expired: isExpired,
            is_blocked: isBlocked,
            days_left: daysLeft,
        };
    }

    async updateCardByAdmin(
        cardId: string,
        data: {
            expires_at?: string | Date;
            extend_days?: number;
            is_blocked?: boolean;
            is_active?: boolean;
            name?: string;
            role?: string;
            mobile_number?: string;
            email?: string;
            website?: string;
            instagram?: string;
            location?: string;
        }
    ): Promise<any> {
        const card = await CardProfile.findById(cardId);
        if (!card) {
            throw new Error('Card profile not found');
        }

        const updates: any = {};

        if (data.name !== undefined) updates.name = data.name.trim();
        if (data.role !== undefined) updates.role = data.role.trim();
        if (data.mobile_number !== undefined) updates.mobile_number = data.mobile_number.trim();
        if (data.email !== undefined) updates.email = data.email.trim();
        if (data.website !== undefined) updates.website = data.website.trim();
        if (data.instagram !== undefined) updates.instagram = data.instagram.trim();
        if (data.location !== undefined) updates.location = data.location.trim();

        // Handle Expiry Extension or Explicit Date
        if (data.extend_days && Number(data.extend_days) > 0) {
            const currentExpiry = card.expires_at ? new Date(card.expires_at) : new Date();
            const baseTime = currentExpiry.getTime() > Date.now() ? currentExpiry.getTime() : Date.now();
            updates.expires_at = new Date(baseTime + Number(data.extend_days) * 24 * 60 * 60 * 1000);
        } else if (data.expires_at) {
            const parsedDate = new Date(data.expires_at);
            if (!isNaN(parsedDate.getTime())) {
                updates.expires_at = parsedDate;
            }
        }

        // Handle Block / Unblock
        if (data.is_blocked !== undefined) {
            updates.is_blocked = Boolean(data.is_blocked);
            updates.is_active = !data.is_blocked;
        } else if (data.is_active !== undefined) {
            updates.is_active = Boolean(data.is_active);
            updates.is_blocked = !data.is_active;
        }

        const updated = await CardProfile.findByIdAndUpdate(cardId, { $set: updates }, { new: true }).populate(
            'owner_id',
            'name email mobile_number profile_picture'
        );

        const now = new Date();
        const expiresAt = updated!.expires_at;
        const isExpired = expiresAt ? now.getTime() > new Date(expiresAt).getTime() : false;
        const isBlocked = Boolean(updated!.is_blocked || updated!.is_active === false);
        const daysLeft = expiresAt
            ? Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / (1000 * 60 * 60 * 24)))
            : 0;

        return {
            ...updated!.toObject(),
            id: String(updated!._id),
            is_expired: isExpired,
            is_blocked: isBlocked,
            days_left: daysLeft,
        };
    }

    async deleteCardByAdmin(cardId: string): Promise<void> {
        const card = await CardProfile.findById(cardId);
        if (!card) throw new Error('Card profile not found');

        // Reset dynamic QR to unassigned if exists
        if (card.qr_token) {
            await dynamicQRRepository.updateByToken(card.qr_token, {
                $set: {
                    status: 'unassigned',
                    manual_redirect_url: null,
                    owner_id: null,
                },
            });
        }

        await CardProfile.findByIdAndDelete(cardId);
    }
}

export const cardProfileService = new CardProfileService();
