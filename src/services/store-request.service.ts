import StoreRequest from '../models/StoreRequest.js';
import StorePlan from '../models/StorePlan.js';
import StoreAddon from '../models/StoreAddon.js';
import User from '../models/User.js';
import { getStoreRequestWhatsapp } from '../config/store.config.js';
import { StoreActor } from './store-core.service.js';
import { storeAdminService } from './store-admin.service.js';

const str = (v: unknown, max: number): string => String(v ?? '').trim().slice(0, max);

export const storeRequestService = {
    /**
     * Needs a signed-in consumer. Name, email and phone come from their Google account and profile,
     * so there is no form. The request is saved first, then a WhatsApp link with the same details is returned.
     * An open request for the same plan is updated instead of duplicated (retries, back button).
     */
    async create(userId: string, body: any) {
        const user = await User.findById(userId);
        if (!user) throw new Error('Sign in to continue');

        const plan = await StorePlan.findOne({ _id: body?.plan_id, is_active: true });
        if (!plan) throw new Error('That plan is no longer available. Choose another.');
        const addonIds: string[] = Array.isArray(body?.addon_ids) ? Array.from(new Set(body.addon_ids.map(String))).slice(0, 10) as string[] : [];
        const addons = addonIds.length ? await StoreAddon.find({ _id: { $in: addonIds }, is_active: true }) : [];

        const open = await StoreRequest.countDocuments({ user_id: user._id, status: 'pending' });
        const total = plan.price + addons.reduce((sum, a) => sum + a.price, 0);
        // The shop's own name (asked on the purchase sheet). Falls back to the saved business, then the person's name.
        const business = str(body?.store_name, 100) || str(user.business || user.name, 100);
        const phone = str(user.mobile_number, 30);

        const fields = {
            user_id: user._id,
            business_name: business,
            contact_name: str(user.name, 100),
            phone,
            email: user.email,
            plan_id: plan._id,
            plan_name: plan.name,
            addon_ids: addons.map((a) => a._id),
            addon_names: addons.map((a) => a.name),
            total_amount: total,
            currency: plan.currency,
            // Anything custom the customer wants. Quoted separately by admin.
            message: str(body?.message, 500),
        };
        let request = await StoreRequest.findOne({ user_id: user._id, plan_id: plan._id, status: 'pending' });
        if (request) {
            request.set(fields);
            await request.save();
        } else {
            if (open >= 5) throw new Error('You already have pending requests. We will contact you soon.');
            request = await StoreRequest.create(fields);
        }

        const lines = [
            'Hi Mochingo, I would like to start a store catalog.',
            `Name: ${user.name}`,
            `Store name: ${business}`,
            `Plan: ${plan.name}`,
            ...(addons.length ? [`Add-ons: ${addons.map((a) => a.name).join(', ')}`] : []),
            `Total: ${plan.currency} ${total}`,
            ...(fields.message ? [`Custom requirement: ${fields.message.replace(/\s+/g, ' ')}`] : []),
            ...(phone ? [`Phone: ${phone}`] : []),
            `Email: ${user.email}`,
            `Request ID: ${String(request._id).slice(-8).toUpperCase()}`,
        ];
        const text = lines.join('\n');
        const number = getStoreRequestWhatsapp();
        return {
            request_id: String(request._id),
            message: text,
            whatsapp_url: number ? `https://wa.me/${number}?text=${encodeURIComponent(text)}` : null,
        };
    },

    async list(query: any) {
        const status = str(query.status, 20);
        const filter = ['pending', 'approved', 'rejected'].includes(status) ? { status } : {};
        const rows = await StoreRequest.find(filter).sort({ created_at: -1 }).limit(200).lean();
        return rows.map((r) => ({
            id: String(r._id),
            short_id: String(r._id).slice(-8).toUpperCase(),
            business_name: r.business_name,
            contact_name: r.contact_name,
            phone: r.phone,
            email: r.email,
            plan_id: String(r.plan_id),
            plan_name: r.plan_name,
            addon_ids: (r.addon_ids || []).map(String),
            addon_names: r.addon_names,
            total_amount: r.total_amount,
            currency: r.currency,
            message: r.message,
            status: r.status,
            store_id: r.store_id ? String(r.store_id) : null,
            admin_note: r.admin_note,
            created_at: r.created_at,
        }));
    },

    /** Creates the store from the request. Admin can adjust anything before it is saved. */
    async approve(id: string, body: any, admin: StoreActor) {
        const request = await StoreRequest.findById(id);
        if (!request) throw new Error('Request not found');
        if (request.status !== 'pending') throw new Error('This request has already been handled');

        const store = await storeAdminService.create(
            {
                name: body?.name || request.business_name,
                slug: body?.slug,
                phone: body?.phone ?? request.phone,
                whatsapp: body?.whatsapp ?? request.phone,
                currency: body?.currency || 'INR',
                owner_email: body?.owner_email ?? request.email,
                plan_id: body?.plan_id || String(request.plan_id),
                addon_ids: body?.addon_ids || request.addon_ids.map(String),
                expires_at: body?.expires_at,
                payment_ref: body?.payment_ref,
                amount: body?.amount ?? request.total_amount,
            },
            admin
        );

        request.status = 'approved';
        request.store_id = store.id;
        request.admin_note = str(body?.note, 300);
        request.handled_by = admin.id as any;
        request.handled_at = new Date();
        await request.save();
        return store;
    },

    async reject(id: string, body: any, admin: StoreActor) {
        const request = await StoreRequest.findById(id);
        if (!request) throw new Error('Request not found');
        if (request.status !== 'pending') throw new Error('This request has already been handled');
        request.status = 'rejected';
        request.admin_note = str(body?.note, 300);
        request.handled_by = admin.id as any;
        request.handled_at = new Date();
        await request.save();
    },
};
