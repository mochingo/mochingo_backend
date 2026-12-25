import './setup-env.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import CardProfile from '../models/CardProfile.js';
import { CARD_TEMPLATES } from '../config/card-studio.config.js';
import CardTemplate from '../models/CardTemplate.js';
import CardTemplateSubscription from '../models/CardTemplateSubscription.js';
import DynamicQR from '../models/DynamicQR.js';
import { DAY, call, createAdmin, createCard, createUser, giveSubscription, holdBack, setPrice, startOrder, startTestServer, stopTestServer } from './helpers.js';

before(startTestServer);
after(stopTestServer);

/** Pretends the renderer of these templates has shipped (they are all unreleased today). Returns the undo. */
const release = (...keys: string[]) => {
    const defs = CARD_TEMPLATES.filter((t) => keys.includes(t.key));
    const before = defs.map((d) => d.rendererReady);
    defs.forEach((d) => { d.rendererReady = true; });
    return () => defs.forEach((d, i) => { d.rendererReady = before[i]; });
};

const near = (a: Date | string, b: Date, toleranceMs = 5_000) => Math.abs(new Date(a).getTime() - b.getTime()) <= toleranceMs;

/** Buys a template for a user through the real API with the dummy payment. */
const buyViaApi = async (bearer: string, key: string) => {
    const { res, orderId, signature } = await startOrder(bearer, key);
    assert.equal(res.status, 201);
    return call(`/api/card/orders/${orderId}/dummy-pay`, { method: 'POST', bearer, body: { outcome: 'success', signature } });
};

describe('who may call what', () => {
    it('admin template endpoints refuse visitors, customers and sales staff, and allow admins', async () => {
        const customer = await createUser();
        const sales = await createAdmin('sales_staff');
        const admin = await createAdmin('admin');
        const superAdmin = await createAdmin('super_admin');

        assert.equal((await call('/api/admin/card-templates')).status, 401);
        assert.equal((await call('/api/admin/card-templates', { bearer: customer.token })).status, 401, 'a customer token is not an admin session');
        assert.equal((await call('/api/admin/card-templates', { cookie: sales.cookie })).status, 403);
        assert.equal((await call('/api/admin/card-templates', { cookie: admin.cookie })).status, 200);
        assert.equal((await call('/api/admin/card-templates', { cookie: superAdmin.cookie })).status, 200);
    });

    it('sales staff cannot change prices, grant access, revoke, or read the audit trail', async () => {
        const sales = await createAdmin('sales_staff');
        const customer = await createUser();
        const attempts = [
            call('/api/admin/card-templates/breeze', { method: 'PATCH', cookie: sales.cookie, body: { price: 1 } }),
            call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: sales.cookie, body: { user_id: customer.id, template_key: 'breeze', duration_days: 30 } }),
            call('/api/admin/card-templates/subscriptions', { cookie: sales.cookie }),
            call('/api/admin/card-templates/orders', { cookie: sales.cookie }),
            call('/api/admin/card-templates/audit', { cookie: sales.cookie }),
        ];
        for (const res of await Promise.all(attempts)) assert.equal(res.status, 403);
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: customer.id }), 0);
    });

    it('the existing admin cards endpoints now require an admin role too', async () => {
        const sales = await createAdmin('sales_staff');
        const admin = await createAdmin('admin');
        assert.equal((await call('/api/admin/cards', { cookie: sales.cookie })).status, 403);
        assert.equal((await call('/api/admin/cards', { cookie: admin.cookie })).status, 200);
    });

    it('customer endpoints need a customer sign-in', async () => {
        for (const path of ['/api/card/subscriptions', '/api/card/orders', '/api/card/abc/design']) {
            assert.equal((await call(path)).status, 401, path);
        }
        assert.equal((await call('/api/card/templates/breeze/orders', { method: 'POST' })).status, 401);
    });

    it('a customer cannot view or change the design of someone else\'s card', async () => {
        const owner = await createUser();
        const other = await createUser();
        await createCard(owner.id, 'dq_owned00001');
        assert.equal((await call('/api/card/dq_owned00001/design', { bearer: other.token })).status, 404);
        assert.equal((await call('/api/card/dq_owned00001/design', { method: 'PUT', bearer: other.token, body: { theme: { accent: '#112233' } } })).status, 404);
        assert.equal((await call('/api/card/dq_owned00001/design', { bearer: owner.token })).status, 200);
    });
});

describe('template catalogue and pricing', () => {
    it('lists Classic as free and seven premium templates', async () => {
        const res = await call('/api/card/templates');
        assert.equal(res.status, 200);
        const templates = res.data.templates;
        assert.equal(templates.length, 8);
        assert.equal(templates.filter((t: any) => t.tier === 'free').length, 1);
        assert.equal(templates.find((t: any) => t.key === 'classic').tier, 'free');
        assert.equal(templates.filter((t: any) => t.tier === 'premium').length, 7);
        assert.equal(res.data.limits.showcaseItemsPerCardTemplate, 20);
        assert.equal(res.data.limits.imagesPerShowcaseItem, 5);
        assert.equal(res.data.dummy_payments, true);
    });

    it('an admin can set a yearly price, and the change is audited', async () => {
        const admin = await createAdmin('admin');
        const res = await call('/api/admin/card-templates/atlas', { method: 'PATCH', cookie: admin.cookie, body: { price: 1499.5 } });
        assert.equal(res.status, 200);
        assert.equal(res.data.price, 1499.5);
        const catalogue = await call('/api/card/templates');
        assert.equal(catalogue.data.templates.find((t: any) => t.key === 'atlas').price, 1499.5);
        const audit = await call('/api/admin/card-templates/audit?template_key=atlas', { cookie: admin.cookie });
        const entry = audit.data.events.find((e: any) => e.action === 'price_change');
        assert.ok(entry);
        assert.deepEqual([entry.before.price, entry.after.price], [999, 1499.5]);
        assert.match(entry.actor_name, /Admin/);
    });

    it('rejects bad prices and any change to Classic', async () => {
        const admin = await createAdmin('admin');
        for (const price of [-5, 'abc', 2_000_000]) {
            assert.equal((await call('/api/admin/card-templates/breeze', { method: 'PATCH', cookie: admin.cookie, body: { price } })).status, 400, String(price));
        }
        assert.equal((await call('/api/admin/card-templates/classic', { method: 'PATCH', cookie: admin.cookie, body: { price: 10 } })).status, 400);
        assert.equal((await call('/api/admin/card-templates/classic', { method: 'PATCH', cookie: admin.cookie, body: { is_enabled: false } })).status, 400);
        assert.equal((await call('/api/admin/card-templates/nope', { method: 'PATCH', cookie: admin.cookie, body: { price: 5 } })).status, 404);
    });

    it('disabling a template blocks new purchases and renewals but keeps existing subscriptions working', async () => {
        const undo = release('olive');
        after(undo);
        const admin = await createAdmin('admin');
        const holder = await createUser();
        const buyer = await createUser();
        await giveSubscription(holder.id, 'olive', -10, 100);
        await createCard(holder.id, 'dq_olivecard01', { template_key: 'olive' });

        await call('/api/admin/card-templates/olive', { method: 'PATCH', cookie: admin.cookie, body: { is_enabled: false } });

        assert.equal((await call('/api/card/templates/olive/orders', { method: 'POST', bearer: buyer.token })).status, 409);
        assert.equal((await call('/api/card/templates/olive/orders', { method: 'POST', bearer: holder.token })).status, 409, 'renewal is a purchase too');
        const stillPublic = await call('/api/card/public/dq_olivecard01');
        assert.equal(stillPublic.data.available, true, 'the existing valid subscription keeps working');
        const mine = await call('/api/card/templates', { bearer: holder.token });
        const olive = mine.data.templates.find((t: any) => t.key === 'olive');
        assert.equal(olive.purchasable, false);
        assert.equal(olive.subscription.status, 'active');

        await call('/api/admin/card-templates/olive', { method: 'PATCH', cookie: admin.cookie, body: { is_enabled: true } });
        assert.equal((await call('/api/card/templates/olive/orders', { method: 'POST', bearer: buyer.token })).status, 201);
    });

    it('a template with no price cannot be bought online (admins can still grant it)', async () => {
        const buyer = await createUser();
        await setPrice('paper', 0);
        assert.equal((await call('/api/card/templates/paper/orders', { method: 'POST', bearer: buyer.token })).status, 409);
        await setPrice('paper', 999);
    });

    it('Classic cannot be bought', async () => {
        const buyer = await createUser();
        assert.equal((await call('/api/card/templates/classic/orders', { method: 'POST', bearer: buyer.token })).status, 404);
    });
});

describe('Classic colour and per-template settings', () => {
    it('lets the owner pick a colour, which the public card then returns', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_classic0001');
        const saved = await call('/api/card/dq_classic0001/design', { method: 'PUT', bearer: owner.token, body: { theme: { accent: '#6036cf' } } });
        assert.equal(saved.status, 200);
        assert.equal(saved.data.template_settings.classic.theme.accent, '#6036CF');
        const pub = await call('/api/card/public/dq_classic0001');
        assert.equal(pub.data.template_key, 'classic');
        assert.equal(pub.data.design.theme.accent, '#6036CF');
        assert.equal(pub.data.profile.name, 'Rahul Menon', 'profile data is unchanged');
    });

    it('rejects invalid colours and colours Classic does not support, and can reset a colour', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_classic0002');
        const put = (body: unknown) => call('/api/card/dq_classic0002/design', { method: 'PUT', bearer: owner.token, body });
        assert.equal((await put({ theme: { accent: 'red' } })).status, 400);
        assert.equal((await put({ theme: { accent: '#12345' } })).status, 400);
        assert.equal((await put({ theme: { accent: 'javascript:alert(1)' } })).status, 400);
        assert.equal((await put({ theme: { background: '#112233' } })).status, 400, 'Classic only has an accent colour');
        assert.equal((await put({ template_key: 'unknown', theme: {} })).status, 400);
        assert.equal((await put({})).status, 400);
        await put({ theme: { accent: '#112233' } });
        const reset = await put({ theme: { accent: '' } });
        assert.equal(reset.data.template_settings.classic.theme.accent, undefined);
    });

    it('a premium template needs an active subscription to switch to', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_premium0001');
        const res = await call('/api/card/dq_premium0001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'breeze' } });
        assert.equal(res.status, 403);
        assert.equal(res.body.data.code, 'subscription_required');
        assert.equal((await CardProfile.findOne({ qr_token: 'dq_premium0001' }))!.template_key, 'classic');
    });

    it('keeps each template\'s own colours when switching back and forth (renderer released)', async () => {
        const owner = await createUser();
        await giveSubscription(owner.id, 'breeze', -1, 300);
        await createCard(owner.id, 'dq_switch00001');
        const put = (body: any) => call('/api/card/dq_switch00001/design', { method: 'PUT', bearer: owner.token, body: body.template_key ? { confirm_publish: true, ...body } : body });

        await put({ theme: { accent: '#111111' } });
        await put({ template_key: 'breeze', theme: { accent: '#0000FF', background: '#EEEEEE' } });
        const back = await put({ template_key: 'classic' });
        assert.equal(back.data.template_key, 'classic');
        assert.equal(back.data.template_settings.classic.theme.accent, '#111111');
        assert.equal(back.data.template_settings.breeze.theme.accent, '#0000FF');
        const again = await put({ template_key: 'breeze' });
        assert.equal(again.data.template_settings.breeze.theme.background, '#EEEEEE');
    });
});

describe('expiry and revocation', () => {
    let unrelease: () => void;
    before(() => { unrelease = release('breeze', 'pulse', 'muse'); });
    after(() => unrelease());

    const setup = async (token: string, startsOffset = -30, expiresOffset = 30) => {
        const owner = await createUser();
        await giveSubscription(owner.id, 'breeze', startsOffset, expiresOffset);
        await createCard(owner.id, token, { template_key: 'breeze', template_settings: { breeze: { theme: { accent: '#0A3FA6' } } } });
        await DynamicQR.create({ token, label: 'x', status: 'assigned', owner_id: owner.id });
        return owner;
    };

    it('shows the card while the subscription is active', async () => {
        await setup('dq_active00001');
        const res = await call('/api/card/public/dq_active00001');
        assert.equal(res.data.available, true);
        assert.equal(res.data.template_key, 'breeze');
        assert.equal(res.data.design.theme.accent, '#0A3FA6');
        assert.equal(res.data.profile.template_settings, undefined, 'other templates\' settings are not sent to the public');
    });

    it('after expiry the public card is unavailable and leaks no profile data', async () => {
        const owner = await setup('dq_expired0001');
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
        const res = await call('/api/card/public/dq_expired0001');
        assert.equal(res.status, 200);
        assert.equal(res.data.available, false);
        assert.equal(res.data.unavailable_reason, 'subscription_expired');
        const raw = JSON.stringify(res.body);
        for (const secret of ['Rahul', 'Menon', '9876543210', 'profile', 'owner_id', 'Founder']) {
            assert.ok(!raw.includes(secret), `the unavailable response must not contain "${secret}"`);
        }
        assert.match(res.cacheControl ?? '', /no-store/);
    });

    it('does not fall back to Classic by itself', async () => {
        const owner = await setup('dq_nofallback1');
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
        assert.equal((await call('/api/card/public/dq_nofallback1')).data.available, false);
        assert.equal((await CardProfile.findOne({ qr_token: 'dq_nofallback1' }))!.template_key, 'breeze');
    });

    it('blocks editing and publishing while expired, but keeps all saved content', async () => {
        const owner = await setup('dq_noedit00001');
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
        const design = await call('/api/card/dq_noedit00001/design', { method: 'PUT', bearer: owner.token, body: { theme: { accent: '#FF0000' } } });
        assert.equal(design.status, 403);
        assert.equal(design.body.data.code, 'subscription_expired');

        const edit = await call('/api/card/setup', { method: 'POST', bearer: owner.token, body: { token: 'dq_noedit00001', name: 'Changed Name' } });
        assert.equal(edit.status, 403, 'profile edits are blocked on an expired premium card too');
        assert.equal(edit.body.data.code, 'subscription_expired');

        const card = await CardProfile.findOne({ qr_token: 'dq_noedit00001' });
        assert.equal(card!.name, 'Rahul Menon');
        assert.equal(card!.template_settings!.breeze.theme!.accent, '#0A3FA6');
    });

    it('the owner can deliberately switch an expired premium card to Classic', async () => {
        const owner = await setup('dq_manual00001');
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
        const res = await call('/api/card/dq_manual00001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'classic', confirm_publish: true } });
        assert.equal(res.status, 200);
        assert.equal((await call('/api/card/public/dq_manual00001')).data.available, true);
    });

    it('renewing restores the same published profile automatically', async () => {
        const owner = await setup('dq_renew000001');
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000), starts_at: new Date(Date.now() - 400 * DAY) } });
        assert.equal((await call('/api/card/public/dq_renew000001')).data.available, false);

        const paid = await buyViaApi(owner.token, 'breeze');
        assert.equal(paid.status, 200);
        assert.equal(paid.data.status, 'paid');

        const res = await call('/api/card/public/dq_renew000001');
        assert.equal(res.data.available, true);
        assert.equal(res.data.template_key, 'breeze');
        assert.equal(res.data.design.theme.accent, '#0A3FA6');
        assert.equal(res.data.profile.name, 'Rahul Menon');
    });

    it('a subscription that has not started yet is unavailable', async () => {
        const owner = await setup('dq_future00001', 5, 400);
        const res = await call('/api/card/public/dq_future00001');
        assert.equal(res.data.available, false);
        assert.equal(res.data.unavailable_reason, 'subscription_not_started');
        void owner;
    });

    it('a card on a premium template with no subscription at all is unavailable', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_nosub000001', { template_key: 'muse' });
        const res = await call('/api/card/public/dq_nosub000001');
        assert.equal(res.data.available, false);
        assert.equal(res.data.unavailable_reason, 'no_subscription');
    });

    it('revoked access makes the card unavailable until it is restored, with nothing lost', async () => {
        const owner = await setup('dq_revoked0001');
        const admin = await createAdmin('admin');
        const sub = await CardTemplateSubscription.findOne({ user_id: owner.id });

        const revoke = await call(`/api/admin/card-templates/subscriptions/${sub!._id}/revoke`, { method: 'POST', cookie: admin.cookie, body: { reason: 'Chargeback' } });
        assert.equal(revoke.status, 200);
        assert.equal(revoke.data.status, 'revoked');
        const gone = await call('/api/card/public/dq_revoked0001');
        assert.equal(gone.data.available, false);
        assert.equal(gone.data.unavailable_reason, 'access_revoked');
        assert.equal((await call('/api/card/dq_revoked0001/design', { method: 'PUT', bearer: owner.token, body: { theme: { accent: '#FF0000' } } })).body.data.code, 'access_revoked');
        assert.equal((await call('/api/card/templates/breeze/orders', { method: 'POST', bearer: owner.token })).status, 409, 'cannot pay around a revocation');

        assert.equal((await call(`/api/admin/card-templates/subscriptions/${sub!._id}/revoke`, { method: 'POST', cookie: admin.cookie, body: {} })).status, 409);

        const restore = await call(`/api/admin/card-templates/subscriptions/${sub!._id}/restore`, { method: 'POST', cookie: admin.cookie, body: { reason: 'Resolved' } });
        assert.equal(restore.data.status, 'active');
        const back = await call('/api/card/public/dq_revoked0001');
        assert.equal(back.data.available, true);
        assert.equal(back.data.design.theme.accent, '#0A3FA6');
        assert.equal((await call(`/api/admin/card-templates/subscriptions/${sub!._id}/restore`, { method: 'POST', cookie: admin.cookie, body: {} })).status, 409);
    });

    it('the template subscription is independent of the digital card\'s own validity', async () => {
        const owner = await setup('dq_indep000001');
        // Card itself expired, template subscription still valid: the existing "card expired" screen applies.
        await CardProfile.updateOne({ qr_token: 'dq_indep000001' }, { $set: { expires_at: new Date(Date.now() - DAY) } });
        const cardExpired = await call('/api/card/public/dq_indep000001');
        assert.equal(cardExpired.data.is_expired, true);

        // Card valid, template subscription expired: unavailable.
        await CardProfile.updateOne({ qr_token: 'dq_indep000001' }, { $set: { expires_at: new Date(Date.now() + 200 * DAY) } });
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000) } });
        const tplExpired = await call('/api/card/public/dq_indep000001');
        assert.equal(tplExpired.data.available, false);

        // Renewing the card does not renew the template, and renewing the template does not extend the card.
        const card = await CardProfile.findOne({ qr_token: 'dq_indep000001' });
        assert.ok(near(card!.expires_at, new Date(Date.now() + 200 * DAY)));
    });

    it('cards blocked by an admin keep their existing behaviour', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_blocked0001', { is_blocked: true, is_active: false });
        const res = await call('/api/card/public/dq_blocked0001');
        assert.equal(res.data.available, true);
        assert.equal(res.data.is_blocked, true);
    });
});

describe('cards created before templates existed', () => {
    it('still load exactly as before, as Classic', async () => {
        const owner = await createUser();
        // Inserted straight into the collection, the way an old document looks: no template fields at all.
        await CardProfile.collection.insertOne({
            owner_id: owner.user._id,
            qr_token: 'dq_legacy00001',
            name: 'Old Customer',
            role: 'Owner',
            mobile_number: '9000000000',
            email: 'old@example.com',
            website: 'old.example.com',
            instagram: '@old',
            location: 'Kochi',
            photo_url: null,
            activated_at: new Date(),
            expires_at: new Date(Date.now() + 100 * DAY),
            subscription_days: 365,
            is_active: true,
            is_blocked: false,
            created_at: new Date(),
            updated_at: new Date(),
        } as any);

        const res = await call('/api/card/public/dq_legacy00001');
        assert.equal(res.status, 200);
        assert.equal(res.data.available, true);
        assert.equal(res.data.template_key, 'classic');
        assert.deepEqual(res.data.design, { theme: { accent: '#111111' }, images: {}, options: {}, links: [] }, 'the template default colour, nothing else');
        for (const field of ['name', 'role', 'mobile_number', 'email', 'website', 'instagram', 'location', 'qr_token']) {
            assert.ok(res.data.profile[field] !== undefined, `${field} is still returned`);
        }
        assert.equal(res.data.profile.name, 'Old Customer');
        assert.equal(res.data.is_expired, false);
        assert.ok(res.data.days_left >= 99);

        const mine = await call('/api/card/my-cards', { bearer: owner.token });
        assert.equal(mine.data.cards[0].template_key, 'classic');
        assert.equal(mine.data.cards[0].template_subscription, null);

        const design = await call('/api/card/dq_legacy00001/design', { bearer: owner.token });
        assert.equal(design.data.template_key, 'classic');
        assert.equal(design.data.current_template_available, true);
    });

    it('can still be edited through the existing setup endpoint', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_legacy00002');
        await DynamicQR.create({ token: 'dq_legacy00002', label: 'x', status: 'assigned', owner_id: owner.id });
        const res = await call('/api/card/setup', { method: 'POST', bearer: owner.token, body: { token: 'dq_legacy00002', name: 'New Name', role: 'Boss' } });
        assert.equal(res.status, 200);
        assert.equal(res.data.profile.name, 'New Name');
        assert.equal(res.data.template_key, 'classic');
    });
});

describe('photo uploads are checked and never stored in the database', () => {
    const upload = async (bearer: string, token: string, bytes: Buffer, type: string, extra: Record<string, string> = {}) => {
        const form = new FormData();
        form.append('token', token);
        form.append('name', 'Photo Test');
        for (const [k, v] of Object.entries(extra)) form.append(k, v);
        form.append('photo', new Blob([new Uint8Array(bytes)], { type }), 'photo.jpg');
        const res = await fetch(`${(await import('./helpers.js')).baseUrlForTests()}/api/card/setup`, { method: 'POST', headers: { Authorization: `Bearer ${bearer}` }, body: form });
        return { status: res.status, body: (await res.json()) as any };
    };

    it('refuses a file that is not really an image, even if it claims to be', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_photo000001');
        await DynamicQR.create({ token: 'dq_photo000001', label: 'x', status: 'assigned', owner_id: owner.id });
        const res = await upload(owner.token, 'dq_photo000001', Buffer.from('<script>alert(1)</script>'), 'image/jpeg');
        assert.equal(res.status, 400);
        assert.match(res.body.message, /JPG, PNG or WebP/);
        assert.equal((await CardProfile.findOne({ qr_token: 'dq_photo000001' }))!.photo_url, null);
    });

    it('ignores a base64 photo_url sent in the form instead of saving it', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_photo000002');
        await DynamicQR.create({ token: 'dq_photo000002', label: 'x', status: 'assigned', owner_id: owner.id });
        const res = await call('/api/card/setup', {
            method: 'POST',
            bearer: owner.token,
            body: { token: 'dq_photo000002', name: 'No Base64', photo_url: 'data:image/png;base64,iVBORw0KGgo=' },
        });
        assert.equal(res.status, 200);
        const saved = await CardProfile.findOne({ qr_token: 'dq_photo000002' });
        assert.notEqual(saved!.photo_url, 'data:image/png;base64,iVBORw0KGgo=');
        assert.ok(!saved!.photo_url);
    });
});

describe('admin manual control and audit trail', () => {
    it('grants a custom duration without payment', async () => {
        const admin = await createAdmin('admin');
        const customer = await createUser();
        const res = await call('/api/admin/card-templates/subscriptions/grant', {
            method: 'POST', cookie: admin.cookie,
            body: { user_id: customer.id, template_key: 'nocturne', duration_days: 45, reason: 'Launch partner' },
        });
        assert.equal(res.status, 201);
        assert.equal(res.data.status, 'active');
        assert.equal(res.data.source, 'admin_grant');
        assert.ok(near(res.data.expires_at, new Date(Date.now() + 45 * DAY)));
        assert.equal(res.data.orders.length, 0, 'a plain grant needs no payment record');
    });

    it('grants exact dates, or a future start (which stays unavailable until it begins)', async () => {
        const admin = await createAdmin('admin');
        const a = await createUser();
        const exact = new Date(Date.now() + 120 * DAY).toISOString();
        const one = await call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body: { user_id: a.id, template_key: 'pulse', expires_at: exact } });
        assert.equal(one.data.expires_at, exact);

        const b = await createUser();
        const future = new Date(Date.now() + 10 * DAY).toISOString();
        const two = await call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body: { user_id: b.id, template_key: 'pulse', starts_at: future, duration_days: 365 } });
        assert.equal(two.data.status, 'scheduled');
        await createCard(b.id, 'dq_sched000001', { template_key: 'pulse' });
        assert.equal((await call('/api/card/public/dq_sched000001')).data.available, false);
    });

    it('extends, changes dates, and shows active, expired and revoked in the list', async () => {
        const admin = await createAdmin('admin');
        const customer = await createUser();
        const created = await call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body: { user_id: customer.id, template_key: 'muse', duration_days: 30 } });
        const id = created.data.id;

        const extended = await call(`/api/admin/card-templates/subscriptions/${id}/extend`, { method: 'POST', cookie: admin.cookie, body: { days: 60, reason: 'Goodwill' } });
        assert.ok(near(extended.data.expires_at, new Date(Date.now() + 90 * DAY)));

        const newExpiry = new Date(Date.now() + 10 * DAY).toISOString();
        const changed = await call(`/api/admin/card-templates/subscriptions/${id}`, { method: 'PATCH', cookie: admin.cookie, body: { expires_at: newExpiry, reason: 'Correction' } });
        assert.equal(changed.data.expires_at, newExpiry);
        assert.equal((await call(`/api/admin/card-templates/subscriptions/${id}`, { method: 'PATCH', cookie: admin.cookie, body: { expires_at: new Date(Date.now() - 400 * DAY).toISOString() } })).status, 400, 'expiry must be after the start');

        const list = await call(`/api/admin/card-templates/subscriptions?search=${encodeURIComponent(customer.user.email)}`, { cookie: admin.cookie });
        assert.equal(list.data.subscriptions.length, 1);
        assert.equal(list.data.subscriptions[0].user.email, customer.user.email);

        await call(`/api/admin/card-templates/subscriptions/${id}/revoke`, { method: 'POST', cookie: admin.cookie, body: { reason: 'Test' } });
        const revokedList = await call('/api/admin/card-templates/subscriptions?status=revoked', { cookie: admin.cookie });
        assert.ok(revokedList.data.subscriptions.some((s: any) => s.id === id));
        await CardTemplateSubscription.updateOne({ _id: id }, { $set: { revoked_at: null, expires_at: new Date(Date.now() - 1000) } });
        const expiredList = await call('/api/admin/card-templates/subscriptions?status=expired', { cookie: admin.cookie });
        assert.ok(expiredList.data.subscriptions.some((s: any) => s.id === id));
        assert.ok(expiredList.data.stats.expired >= 1);
    });

    it('records manual and complimentary payments in the purchase history', async () => {
        const admin = await createAdmin('admin');
        const customer = await createUser();
        const manual = await call('/api/admin/card-templates/subscriptions/grant', {
            method: 'POST', cookie: admin.cookie,
            body: { user_id: customer.id, template_key: 'paper', duration_days: 365, kind: 'manual_payment', payment: { amount: 1200, mode: 'upi', reference: 'UPI-778899' }, reason: 'Paid at the stall' },
        });
        assert.equal(manual.status, 201);
        assert.equal(manual.data.source, 'manual_payment');
        assert.equal(manual.data.orders[0].amount, 1200);
        assert.equal(manual.data.orders[0].payment_mode, 'upi');
        assert.equal(manual.data.orders[0].payment_reference, 'UPI-778899');

        const gift = await call('/api/admin/card-templates/subscriptions/grant', {
            method: 'POST', cookie: admin.cookie,
            body: { user_id: customer.id, template_key: 'paper', duration_days: 30, kind: 'complimentary', reason: 'Gift' },
        });
        assert.ok(near(gift.data.expires_at, new Date(Date.now() + 395 * DAY)), 'adds to the paid year');
        assert.equal(gift.data.orders.find((o: any) => o.payment_mode === 'complimentary').amount, 0);

        const mine = await call('/api/card/orders', { bearer: customer.token });
        assert.equal(mine.data.length, 2, 'the customer sees both in their history');
        const all = await call(`/api/admin/card-templates/orders?user_id=${customer.id}`, { cookie: admin.cookie });
        assert.equal(all.data.total, 2);
    });

    it('records who did each manual action, when, and why', async () => {
        const admin = await createAdmin('admin');
        const customer = await createUser();
        const grant = await call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body: { user_id: customer.id, template_key: 'atlas', duration_days: 30, reason: 'Trial' } });
        const id = grant.data.id;
        await call(`/api/admin/card-templates/subscriptions/${id}/extend`, { method: 'POST', cookie: admin.cookie, body: { days: 5, reason: 'Extra' } });
        await call(`/api/admin/card-templates/subscriptions/${id}/revoke`, { method: 'POST', cookie: admin.cookie, body: { reason: 'Abuse' } });
        await call(`/api/admin/card-templates/subscriptions/${id}/restore`, { method: 'POST', cookie: admin.cookie, body: { reason: 'Appeal won' } });

        const audit = await call(`/api/admin/card-templates/audit?user_id=${customer.id}`, { cookie: admin.cookie });
        const actions = audit.data.events.map((e: any) => e.action).reverse();
        assert.deepEqual(actions, ['grant', 'extend', 'revoke', 'restore']);
        for (const e of audit.data.events) {
            assert.equal(e.actor_kind, 'admin');
            assert.match(e.actor_name, /^Admin \d+$/);
            assert.ok(e.created_at);
        }
        const revoke = audit.data.events.find((e: any) => e.action === 'revoke');
        assert.equal(revoke.reason, 'Abuse');
        assert.equal(revoke.before.status, 'active');
        assert.equal(revoke.after.status, 'revoked');
    });

    it('a new grant switches a revoked customer back on', async () => {
        const admin = await createAdmin('admin');
        const customer = await createUser();
        const first = await call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body: { user_id: customer.id, template_key: 'olive', duration_days: 30 } });
        await call(`/api/admin/card-templates/subscriptions/${first.data.id}/revoke`, { method: 'POST', cookie: admin.cookie, body: {} });
        const again = await call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body: { user_id: customer.id, template_key: 'olive', duration_days: 30 } });
        assert.equal(again.data.status, 'active');
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: customer.id }), 1, 'still one subscription per template');
    });

    it('rejects invalid grants', async () => {
        const admin = await createAdmin('admin');
        const customer = await createUser();
        const grant = (body: Record<string, unknown>) => call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body });
        assert.equal((await grant({ user_id: customer.id, template_key: 'breeze' })).status, 400, 'needs a duration or expiry');
        assert.equal((await grant({ user_id: customer.id, template_key: 'breeze', duration_days: 30, expires_at: new Date().toISOString() })).status, 400, 'not both');
        assert.equal((await grant({ user_id: customer.id, template_key: 'breeze', duration_days: 0 })).status, 400);
        assert.equal((await grant({ user_id: customer.id, template_key: 'breeze', duration_days: 99999 })).status, 400);
        assert.equal((await grant({ user_id: customer.id, template_key: 'breeze', expires_at: 'not a date' })).status, 400);
        assert.equal((await grant({ user_id: customer.id, template_key: 'breeze', expires_at: new Date(Date.now() - DAY).toISOString(), starts_at: new Date().toISOString() })).status, 400);
        assert.equal((await grant({ user_id: customer.id, template_key: 'classic', duration_days: 30 })).status, 400);
        assert.equal((await grant({ user_id: customer.id, template_key: 'nope', duration_days: 30 })).status, 404);
        assert.equal((await grant({ user_id: '64b000000000000000000000', template_key: 'breeze', duration_days: 30 })).status, 404);
        assert.equal((await grant({ user_id: 'not-an-id', template_key: 'breeze', duration_days: 30 })).status, 404);
        assert.equal((await grant({ user_id: customer.id, template_key: 'breeze', duration_days: 30, kind: 'manual_payment' })).status, 400, 'a manual payment needs an amount');
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: customer.id }), 0);
    });
});

describe('dummy payment gateway endpoints', () => {
    it('are refused in production: no dummy checkout, no simulated payment', async () => {
        const customer = await createUser();
        const { orderId, signature } = await startOrder(customer.token, 'breeze');

        const saved = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const pay = await call(`/api/card/orders/${orderId}/dummy-pay`, { method: 'POST', bearer: customer.token, body: { outcome: 'success', signature } });
            assert.equal(pay.status, 404);
            const create = await call('/api/card/templates/olive/orders', { method: 'POST', bearer: customer.token });
            assert.equal(create.status, 503, 'no payment provider is available, so no order can start');
            const catalogue = await call('/api/card/templates');
            assert.equal(catalogue.data.dummy_payments, false);
            assert.equal(catalogue.data.online_payments_available, false);
            assert.equal(catalogue.data.templates.find((t: any) => t.key === 'breeze').purchasable, false);
        } finally {
            process.env.NODE_ENV = saved;
        }
        assert.equal(await CardTemplateSubscription.countDocuments({ user_id: customer.id }), 0);
    });

    it('simulate success, failure and cancellation over HTTP', async () => {
        const customer = await createUser();
        const first = await startOrder(customer.token, 'breeze');
        const failed = await call(`/api/card/orders/${first.orderId}/dummy-pay`, { method: 'POST', bearer: customer.token, body: { outcome: 'failed', signature: first.signature } });
        assert.equal(failed.data.status, 'pending');
        const cancelled = await call(`/api/card/orders/${first.orderId}/cancel`, { method: 'POST', bearer: customer.token });
        assert.equal(cancelled.data.status, 'cancelled');

        // Starting again replaces any earlier unpaid order for the same template.
        const second = await startOrder(customer.token, 'breeze');
        const third = await startOrder(customer.token, 'breeze');
        assert.equal((await call('/api/card/orders', { bearer: customer.token })).data.filter((o: any) => o.status === 'pending').length, 1);
        void second;
        const ok = await call(`/api/card/orders/${third.orderId}/dummy-pay`, { method: 'POST', bearer: customer.token, body: { outcome: 'success', signature: third.signature } });
        assert.equal(ok.data.status, 'paid');
        const subs = await call('/api/card/subscriptions', { bearer: customer.token });
        assert.equal(subs.data[0].status, 'active');
        assert.ok(subs.data[0].days_left >= 364);
    });
});

describe('Google sign-in mock mode is limited to development and test', () => {
    it('is refused when the server is not in development/test and no Google client is configured', async () => {
        const credential = JSON.stringify({ sub: 'attacker', email: 'victim@example.com', name: 'Victim' });
        const allowed = await call('/api/consumer/auth/google', { method: 'POST', body: { credential } });
        assert.equal(allowed.status, 200, 'works in test, as it does for local development');

        const saved = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const refused = await call('/api/consumer/auth/google', { method: 'POST', body: { credential } });
            assert.notEqual(refused.status, 200);
            assert.match(refused.body.message, /not configured/);
        } finally {
            process.env.NODE_ENV = saved;
        }
    });
});

void CardTemplate;


describe('choosing an unlocked template for a card (renderer not released yet)', () => {
    it('stores the choice per card as a draft, charges nothing, and never publishes or swaps the design', async (t0) => {
        t0.after(holdBack('olive'));
        const admin = await createAdmin('admin');
        const owner = await createUser();
        await createCard(owner.id, 'dq_olive000001', { name: 'Card One' });
        await createCard(owner.id, 'dq_olive000002', { name: 'Card Two' });
        const orderCount = async () => (await call('/api/card/orders', { bearer: owner.token })).data.length;

        // 1. Locked: refused, nothing stored.
        const locked = await call('/api/card/dq_olive000001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'olive' } });
        assert.equal(locked.status, 403);
        assert.equal(locked.body.data.code, 'subscription_required');

        // 2. Admin unlocks Olive manually.
        await call('/api/admin/card-templates/subscriptions/grant', { method: 'POST', cookie: admin.cookie, body: { user_id: owner.id, template_key: 'olive', duration_days: 365 } });
        const catalogue = await call('/api/card/templates', { bearer: owner.token });
        const olive = catalogue.data.templates.find((t: any) => t.key === 'olive');
        assert.equal(olive.subscription.status, 'active');
        assert.equal(olive.subscription.source, 'admin_grant');
        assert.equal(olive.renderer_ready, false);

        // 3. Choosing it needs no payment; it is a draft on THIS card only.
        const chosen = await call('/api/card/dq_olive000001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'olive' } });
        assert.equal(chosen.status, 200);
        assert.equal(chosen.data.draft_template_key, 'olive');
        assert.equal(chosen.data.template_key, 'classic', 'still published as Classic: nothing is silently substituted or published');
        assert.equal(await orderCount(), 0, 'no payment involved');

        const mine = (await call('/api/card/my-cards', { bearer: owner.token })).data.cards;
        const one = mine.find((c: any) => c.qr_token === 'dq_olive000001');
        const two = mine.find((c: any) => c.qr_token === 'dq_olive000002');
        assert.equal(one.draft_template_key, 'olive');
        assert.equal(one.draft_template_subscription.status, 'active');
        assert.equal(two.draft_template_key, null, 'the other card is unaffected');

        // 4. The public card is untouched and does not reveal the draft.
        const pub = await call('/api/card/public/dq_olive000001');
        assert.equal(pub.data.available, true);
        assert.equal(pub.data.template_key, 'classic');
        assert.equal(pub.data.profile.draft_template_key, undefined);
        assert.equal(pub.data.profile.name, 'Card One', 'contact details preserved');

        // 5. Olive settings survive switching away and back; choosing Classic clears the draft.
        await call('/api/card/dq_olive000001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'olive', theme: { accent: '#445533' } } });
        const back = await call('/api/card/dq_olive000001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'classic' } });
        assert.equal(back.data.draft_template_key, null);
        assert.equal(back.data.template_settings.olive.theme.accent, '#445533');
        const again = await call('/api/card/dq_olive000001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'olive' } });
        assert.equal(again.data.template_settings.olive.theme.accent, '#445533');
    });

    it('other locked templates stay unavailable for every card of that customer', async () => {
        const owner = await createUser();
        await giveSubscription(owner.id, 'olive', -1, 300);
        await createCard(owner.id, 'dq_olive000003');
        for (const key of ['breeze', 'nocturne', 'atlas', 'pulse', 'muse', 'paper']) {
            const res = await call('/api/card/dq_olive000003/design', { method: 'PUT', bearer: owner.token, body: { template_key: key } });
            assert.equal(res.status, 403, key);
        }
        assert.equal((await CardProfile.findOne({ qr_token: 'dq_olive000003' }))!.draft_template_key, null);
    });

    it('an expired subscription cannot be chosen, and another customer cannot choose it for your card', async () => {
        const owner = await createUser();
        const other = await createUser();
        await giveSubscription(owner.id, 'olive', -400, -5);
        await createCard(owner.id, 'dq_olive000004');
        const expired = await call('/api/card/dq_olive000004/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'olive' } });
        assert.equal(expired.body.data.code, 'subscription_expired');
        await giveSubscription(other.id, 'olive', -1, 300);
        assert.equal((await call('/api/card/dq_olive000004/design', { method: 'PUT', bearer: other.token, body: { template_key: 'olive' } })).status, 404);
    });
});


describe('unreleased templates are never published', () => {
    it('a card whose template has no released design is unavailable, even with a valid subscription', async (t0) => {
        t0.after(holdBack('nocturne'));
        const owner = await createUser();
        await giveSubscription(owner.id, 'nocturne', -1, 300);
        await createCard(owner.id, 'dq_unrel000001', { template_key: 'nocturne', name: 'Secret Name' });
        const res = await call('/api/card/public/dq_unrel000001');
        assert.equal(res.data.available, false);
        assert.equal(res.data.unavailable_reason, 'template_unavailable');
        assert.ok(!JSON.stringify(res.body).includes('Secret Name'));
    });

    it('the public card is never cacheable, in every state', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_nocache00001');
        for (const token of ['dq_nocache00001', 'dq_doesnotexist']) {
            const res = await call(`/api/card/public/${token}`);
            assert.match(res.cacheControl ?? '', /no-store/);
        }
    });

    it('a card is found whatever the case of its token, as printed on NFC tags and QR codes', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_casetest001');
        assert.equal((await call('/api/card/public/dq_casetest001')).data.available, true);
        assert.equal((await call('/api/card/public/DQ_CASETEST001')).data.available, true);
    });
});
