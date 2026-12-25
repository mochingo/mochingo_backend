import './setup-env.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import CardProfile from '../models/CardProfile.js';
import CardShowcaseItem from '../models/CardShowcaseItem.js';
import CardTemplateSubscription from '../models/CardTemplateSubscription.js';
import { CARD_LIMITS, CARD_TEMPLATES } from '../config/card-studio.config.js';
import { DAY, call, createAdmin, createCard, createUser, giveSubscription, holdBack, startTestServer, stopTestServer } from './helpers.js';

before(startTestServer);
after(stopTestServer);

const img = (token: string, n = 1) => `https://res.cloudinary.com/demo/image/upload/v1/mochingo/cards/${token}/pic${n}.jpg`;
const add = (token: string, bearer: string, body: Record<string, unknown> = {}, template = 'breeze') =>
    call(`/api/card/${token}/showcase`, { method: 'POST', bearer, body: { template_key: template, title: 'Coconut latte', ...body } });
const publish = (token: string, bearer: string, key = 'breeze') => call(`/api/card/${token}/design`, { method: 'PUT', bearer, body: { template_key: key, confirm_publish: true } });

/** An owner whose card is published on Breeze with an active subscription. */
const live = async (token: string) => {
    const owner = await createUser();
    await giveSubscription(owner.id, 'breeze', -1, 300);
    await createCard(owner.id, token, { mobile_number: '9876543210', name: 'Rahul Menon', location: 'Kochi, Kerala' });
    assert.equal((await publish(token, owner.token)).status, 200);
    return owner;
};

describe('showcase management (owner)', () => {
    it('creates, edits, features, hides and deletes items, keeping the list in a stable order', async () => {
        const owner = await live('dq_sc_manage001');
        const t = 'dq_sc_manage001';
        const a = await add(t, owner.token, { title: 'Coconut latte', category: 'Cold drinks', price: '₹180', description: 'Cold brew', images: [img(t)] });
        assert.equal(a.status, 201);
        const b = await add(t, owner.token, { title: 'Avocado toast' });
        const c = await add(t, owner.token, { title: 'Basque cheesecake' });
        const list = await call(`/api/card/${t}/showcase?template_key=breeze`, { bearer: owner.token });
        assert.deepEqual(list.data.items.map((i: any) => i.title), ['Coconut latte', 'Avocado toast', 'Basque cheesecake']);
        assert.equal(list.data.limits.max_items, CARD_LIMITS.showcaseItemsPerCardTemplate);

        const edited = await call(`/api/card/${t}/showcase/${c.data.id}`, { method: 'PUT', bearer: owner.token, body: { featured: true, price: '₹240' } });
        assert.equal(edited.status, 200);
        assert.equal(edited.data.title, 'Basque cheesecake', 'a partial edit keeps the other fields');
        const afterFeature = await call(`/api/card/${t}/showcase?template_key=breeze`, { bearer: owner.token });
        assert.equal(afterFeature.data.items[0].title, 'Basque cheesecake', 'featured items come first');

        await call(`/api/card/${t}/showcase/${b.data.id}`, { method: 'PUT', bearer: owner.token, body: { visible: false } });
        const pub = await call(`/api/card/public/${t}/showcase`);
        assert.deepEqual(pub.data.items.map((i: any) => i.title), ['Basque cheesecake', 'Coconut latte'], 'hidden items are not public');
        assert.equal((await call(`/api/card/public/${t}/showcase/${b.data.id}`)).status, 404, 'a hidden item has no page');

        assert.equal((await call(`/api/card/${t}/showcase/${a.data.id}`, { method: 'DELETE', bearer: owner.token })).status, 200);
        assert.equal((await CardShowcaseItem.countDocuments({ qr_token: t })), 2);
    });

    it('reorders by the full list only, so no item can be lost', async () => {
        const owner = await live('dq_sc_order0001');
        const t = 'dq_sc_order0001';
        const ids: string[] = [];
        for (const title of ['One', 'Two', 'Three']) ids.push((await add(t, owner.token, { title })).data.id);
        const put = (list: string[]) => call(`/api/card/${t}/showcase/order`, { method: 'PUT', bearer: owner.token, body: { template_key: 'breeze', ids: list } });
        const ok = await put([ids[2], ids[0], ids[1]]);
        assert.deepEqual(ok.data.items.map((i: any) => i.title), ['Three', 'One', 'Two']);
        assert.equal((await put([ids[0], ids[1]])).status, 400, 'a missing item is refused');
        assert.equal((await put([ids[0], ids[0], ids[1]])).status, 400, 'a repeated item is refused');
        assert.equal((await put([ids[0], ids[1], '64b000000000000000000000'])).status, 400, 'a foreign item is refused');
        assert.equal((await CardShowcaseItem.countDocuments({ qr_token: t })), 3);
    });

    it('validates every field and enforces the configurable limits on the server', async () => {
        const owner = await live('dq_sc_limits0001');
        const t = 'dq_sc_limits0001';
        assert.equal((await add(t, owner.token, { title: '' })).status, 400);
        assert.equal((await add(t, owner.token, { title: 'x'.repeat(81) })).status, 400);
        assert.equal((await add(t, owner.token, { description: 'x'.repeat(1001) })).status, 400);
        assert.equal((await add(t, owner.token, { enquiry_url: 'javascript:alert(1)' })).status, 400);
        assert.equal((await add(t, owner.token, { enquiry_url: 'https://1111' })).status, 400);
        assert.equal((await add(t, owner.token, { images: ['https://evil.example.com/a.jpg'] })).status, 400, 'only photos uploaded for this card');
        assert.equal((await add(t, owner.token, { images: [img('someone_else_card')] })).status, 400);
        const tooMany = Array.from({ length: CARD_LIMITS.imagesPerShowcaseItem + 1 }, (_, i) => img(t, i));
        assert.equal((await add(t, owner.token, { images: tooMany })).status, 400);
        const fine = await add(t, owner.token, { images: tooMany.slice(0, CARD_LIMITS.imagesPerShowcaseItem), enquiry_url: 'https://wa.me/919876543210' });
        assert.equal(fine.status, 201);

        const original = CARD_LIMITS.showcaseItemsPerCardTemplate;
        CARD_LIMITS.showcaseItemsPerCardTemplate = 3; // the limit is configuration, not a constant
        try {
            await add(t, owner.token, { title: 'Two' });
            await add(t, owner.token, { title: 'Three' });
            const over = await add(t, owner.token, { title: 'Four' });
            assert.equal(over.status, 400);
            assert.match(over.body.message, /up to 3 items/);
        } finally {
            CARD_LIMITS.showcaseItemsPerCardTemplate = original;
        }
    });

    it('is private to the owner and needs a template that has a showcase', async () => {
        const owner = await live('dq_sc_private001');
        const t = 'dq_sc_private001';
        const created = await add(t, owner.token);
        const stranger = await createUser();
        assert.equal((await call(`/api/card/${t}/showcase?template_key=breeze`, { bearer: stranger.token })).status, 404);
        assert.equal((await add(t, stranger.token)).status, 404);
        assert.equal((await call(`/api/card/${t}/showcase/${created.data.id}`, { method: 'PUT', bearer: stranger.token, body: { title: 'Hacked' } })).status, 404);
        assert.equal((await call(`/api/card/${t}/showcase/${created.data.id}`, { method: 'DELETE', bearer: stranger.token })).status, 404);
        assert.equal((await call(`/api/card/${t}/showcase?template_key=breeze`)).status, 401);
        assert.equal((await add(t, owner.token, {}, 'classic')).status, 400, 'Classic has no showcase');
        assert.equal((await add(t, owner.token, {}, 'nope')).status, 400);
        assert.equal((await CardShowcaseItem.findById(created.data.id))!.title, 'Coconut latte');
    });

    it('needs valid access to the template: items can be read but not changed once it has expired', async () => {
        const owner = await live('dq_sc_expired001');
        const t = 'dq_sc_expired001';
        const created = await add(t, owner.token);
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000), starts_at: new Date(Date.now() - 400 * DAY) } });
        assert.equal((await add(t, owner.token, { title: 'New' })).status, 403);
        assert.equal((await call(`/api/card/${t}/showcase/${created.data.id}`, { method: 'PUT', bearer: owner.token, body: { title: 'Edited' } })).status, 403);
        assert.equal((await call(`/api/card/${t}/showcase/${created.data.id}`, { method: 'DELETE', bearer: owner.token })).status, 403);
        assert.equal((await call(`/api/card/${t}/showcase?template_key=breeze`, { bearer: owner.token })).data.items.length, 1, 'nothing is lost');
    });

    it('keeps showcase data separately for each card and template', async () => {
        const owner = await live('dq_sc_card000001');
        await giveSubscription(owner.id, 'olive', -1, 300);
        await createCard(owner.id, 'dq_sc_card000002');
        await add('dq_sc_card000001', owner.token, { title: 'Breeze item' });
        await add('dq_sc_card000001', owner.token, { title: 'Olive item' }, 'olive');
        await add('dq_sc_card000002', owner.token, { title: 'Second card item' });
        const titles = async (token: string, key: string) => (await call(`/api/card/${token}/showcase?template_key=${key}`, { bearer: owner.token })).data.items.map((i: any) => i.title);
        assert.deepEqual(await titles('dq_sc_card000001', 'breeze'), ['Breeze item']);
        assert.deepEqual(await titles('dq_sc_card000001', 'olive'), ['Olive item']);
        assert.deepEqual(await titles('dq_sc_card000002', 'breeze'), ['Second card item']);
    });
});

describe('public showcase pages', () => {
    it('shows only the items of the button a visitor tapped, plus items not tied to any button', async () => {
        const owner = await live('dq_sc_buttons01');
        const t = 'dq_sc_buttons01';
        await add(t, owner.token, { title: 'Villa', link_id: 'btn-projects' });
        await add(t, owner.token, { title: 'Studio map', link_id: 'btn-studio' });
        await add(t, owner.token, { title: 'Everywhere' });
        const titlesOf = async (q = '') => (await call(`/api/card/public/${t}/showcase${q}`)).data.items.map((i: any) => i.title).sort();
        assert.deepEqual(await titlesOf(), ['Everywhere', 'Studio map', 'Villa'], 'no button given: everything');
        assert.deepEqual(await titlesOf('?link=btn-projects'), ['Everywhere', 'Villa']);
        assert.deepEqual(await titlesOf('?link=btn-studio'), ['Everywhere', 'Studio map']);
        const bad = await add(t, owner.token, { title: 'Bad', link_id: 'no way!' });
        assert.equal(bad.status, 400, 'an invalid button id is refused');
    });

    it('shows a visible item with its enquiry button, falling back to WhatsApp on the card phone', async () => {
        const owner = await live('dq_sc_public0001');
        const t = 'dq_sc_public0001';
        const item = await add(t, owner.token, { title: 'Avocado toast', category: 'Brunch', price: '₹320', images: [img(t, 1), img(t, 2)] });
        const list = await call(`/api/card/public/${t}/showcase`);
        assert.equal(list.status, 200);
        assert.equal(list.cacheControl, 'no-store, max-age=0');
        assert.equal(list.data.card.name, 'Rahul Menon');
        assert.equal(list.data.showcase.title, 'Menu');
        const detail = await call(`/api/card/public/${t}/showcase/${item.data.id}`);
        assert.equal(detail.data.item.cta.label, 'Ask on WhatsApp');
        assert.match(detail.data.item.cta.url, /^https:\/\/wa\.me\/919876543210\?text=/);
        assert.deepEqual(detail.data.position, { index: 1, total: 1 });
        assert.equal(JSON.stringify(detail.data).includes('owner_id'), false, 'no private fields are sent');
        assert.equal(JSON.stringify(detail.data).includes('mobile_number'), false);

        // The customer's own button text and address win, per item first and then for the whole page.
        await call(`/api/card/${t}/design`, { method: 'PUT', bearer: owner.token, body: { options: { cta_label: 'Reserve a table', cta_url: 'https://example.com/book', showcase_title: 'Our menu' } } });
        const custom = await call(`/api/card/public/${t}/showcase/${item.data.id}`);
        assert.deepEqual(custom.data.item.cta, { label: 'Reserve a table', url: 'https://example.com/book' });
        assert.equal(custom.data.showcase.title, 'Our menu');
        await call(`/api/card/${t}/showcase/${item.data.id}`, { method: 'PUT', bearer: owner.token, body: { enquiry_label: 'Order now', enquiry_url: 'tel:+919876543210' } });
        assert.deepEqual((await call(`/api/card/public/${t}/showcase/${item.data.id}`)).data.item.cta, { label: 'Order now', url: 'tel:+919876543210' });
    });

    it('has no pages unless the template is published, active and the card is live', async () => {
        const owner = await live('dq_sc_gone000001');
        const t = 'dq_sc_gone000001';
        const item = await add(t, owner.token);
        const open = () => call(`/api/card/public/${t}/showcase`);
        const openItem = () => call(`/api/card/public/${t}/showcase/${item.data.id}`);
        assert.equal((await open()).status, 200);

        // Expired subscription
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() - 1000), starts_at: new Date(Date.now() - 400 * DAY) } });
        assert.equal((await open()).status, 404);
        assert.equal((await openItem()).status, 404);
        // Renewed: the same pages come back, nothing lost
        await CardTemplateSubscription.updateOne({ user_id: owner.id }, { $set: { expires_at: new Date(Date.now() + 100 * DAY) } });
        assert.equal((await open()).status, 200);

        // Revoked access
        const admin = await createAdmin('super_admin');
        const sub = await CardTemplateSubscription.findOne({ user_id: owner.id });
        await call(`/api/admin/card-templates/subscriptions/${sub!._id}/revoke`, { method: 'POST', cookie: admin.cookie, body: { reason: 'Chargeback' } });
        assert.equal((await open()).status, 404);
        assert.equal((await openItem()).status, 404);
        await CardTemplateSubscription.updateOne({ _id: sub!._id }, { $set: { status: 'active', revoked_at: null } });
        assert.equal((await open()).status, 200);

        // Blocked card and expired card
        await CardProfile.updateOne({ qr_token: t }, { $set: { is_blocked: true } });
        assert.equal((await open()).status, 404);
        await CardProfile.updateOne({ qr_token: t }, { $set: { is_blocked: false, expires_at: new Date(Date.now() - 1000) } });
        assert.equal((await open()).status, 404);
        await CardProfile.updateOne({ qr_token: t }, { $set: { expires_at: new Date(Date.now() + 100 * DAY) } });

        // Another template published: items of Breeze are not shown under it
        await call(`/api/card/${t}/design`, { method: 'PUT', bearer: owner.token, body: { template_key: 'classic', confirm_publish: true } });
        assert.equal((await open()).status, 404);
        assert.equal((await openItem()).status, 404);
        assert.equal((await call('/api/card/public/does_not_exist/showcase')).status, 404);
    });

    it('never serves the pages of a template that is not released, even with items saved', async (t0) => {
        t0.after(holdBack('olive'));
        const owner = await createUser();
        await giveSubscription(owner.id, 'olive', -1, 300);
        await createCard(owner.id, 'dq_sc_olive00001');
        const item = await add('dq_sc_olive00001', owner.token, {}, 'olive');
        assert.equal(item.status, 201, 'the owner can prepare content before release');
        await CardProfile.updateOne({ qr_token: 'dq_sc_olive00001' }, { $set: { template_key: 'olive' } }); // forced by hand
        assert.equal((await call('/api/card/public/dq_sc_olive00001/showcase')).status, 404);
        assert.equal((await call(`/api/card/public/dq_sc_olive00001/showcase/${item.data.id}`)).status, 404);
        assert.equal(CARD_TEMPLATES.find((t) => t.key === 'olive')!.rendererReady, false);
    });

    it('answers 404 for an invalid item id', async () => {
        await live('dq_sc_badid00001');
        assert.equal((await call('/api/card/public/dq_sc_badid00001/showcase/not-an-id')).status, 404);
    });
});

describe('publishing needs the customer\'s confirmation', () => {
    it('a saved draft or any template change is only published with confirm_publish', async () => {
        const owner = await createUser();
        await giveSubscription(owner.id, 'breeze', -1, 300);
        await createCard(owner.id, 'dq_sc_confirm0001');
        const without = await call('/api/card/dq_sc_confirm0001/design', { method: 'PUT', bearer: owner.token, body: { template_key: 'breeze' } });
        assert.equal(without.status, 409);
        assert.equal((await CardProfile.findOne({ qr_token: 'dq_sc_confirm0001' }))!.template_key, 'classic');
        // Settings alone never change what is published.
        const settingsOnly = await call('/api/card/dq_sc_confirm0001/design', { method: 'PUT', bearer: owner.token, body: { configs: { breeze: { theme: { accent: '#0B3D9E' } } } } });
        assert.equal(settingsOnly.status, 200);
        assert.equal(settingsOnly.data.template_key, 'classic');
        const confirmed = await publish('dq_sc_confirm0001', owner.token);
        assert.equal(confirmed.data.template_key, 'breeze');
    });

    it('Classic still shows its original look for cards with no saved colour', async () => {
        const owner = await createUser();
        await createCard(owner.id, 'dq_sc_classic0001');
        const res = await call('/api/card/public/dq_sc_classic0001');
        assert.equal(res.data.design.theme.accent, '#111111');
        assert.equal((await CardProfile.findOne({ qr_token: 'dq_sc_classic0001' }))!.template_settings && Object.keys((await CardProfile.findOne({ qr_token: 'dq_sc_classic0001' }))!.template_settings as object).length, 0);
    });
});

describe('every premium template runs on the same showcase engine', () => {
    for (const key of ['olive', 'nocturne', 'atlas', 'pulse', 'muse', 'paper']) {
        it(`${key}: customer manages items, publishes with confirmation, and visitors see only what is visible, until access ends`, async () => {
            const owner = await createUser();
            const t = `dq_p5_${key}0001`;
            await giveSubscription(owner.id, key, -1, 300);
            await createCard(owner.id, t, { mobile_number: '9876543210', name: 'Test Person' });

            const unconfirmed = await call(`/api/card/${t}/design`, { method: 'PUT', bearer: owner.token, body: { template_key: key } });
            assert.equal(unconfirmed.status, 409, 'publishing needs the customer\'s confirmation');
            assert.equal((await publish(t, owner.token, key)).status, 200);

            const shown = await add(t, owner.token, { title: 'Visible one', category: 'A', images: [img(t)] }, key);
            const hidden = await add(t, owner.token, { title: 'Hidden one', visible: false }, key);
            assert.equal(shown.status, 201);
            assert.equal(hidden.status, 201);

            const list = await call(`/api/card/public/${t}/showcase`);
            assert.equal(list.status, 200);
            assert.equal(list.data.template_key, key);
            assert.deepEqual(list.data.items.map((i: any) => i.title), ['Visible one']);
            assert.equal((await call(`/api/card/public/${t}/showcase/${shown.data.id}`)).status, 200);
            assert.equal((await call(`/api/card/public/${t}/showcase/${hidden.data.id}`)).status, 404);

            // Another template's items stay separate.
            const other = await call(`/api/card/${t}/showcase?template_key=${key}`, { bearer: owner.token });
            assert.equal(other.data.items.length, 2);

            // Access ends: nothing is served, nothing is lost; renewal brings it back.
            await CardTemplateSubscription.updateOne({ user_id: owner.id, template_key: key }, { $set: { expires_at: new Date(Date.now() - DAY) } });
            assert.equal((await call(`/api/card/public/${t}/showcase`)).status, 404);
            assert.equal((await call(`/api/card/public/${t}/showcase/${shown.data.id}`)).status, 404);
            assert.equal((await CardShowcaseItem.countDocuments({ qr_token: t })), 2, 'saved data is kept');
            await CardTemplateSubscription.updateOne({ user_id: owner.id, template_key: key }, { $set: { expires_at: new Date(Date.now() + 30 * DAY) } });
            assert.equal((await call(`/api/card/public/${t}/showcase`)).status, 200, 'renewal restores access');
        });
    }

    it('Nocturne accepts three collection photos and Muse keeps customer-chosen numbers', async () => {
        const owner = await createUser();
        const t = 'dq_p5_slots00001';
        await giveSubscription(owner.id, 'nocturne', -1, 300);
        await giveSubscription(owner.id, 'muse', -1, 300);
        await createCard(owner.id, t, { name: 'Slots Person' });
        const photo = (n: number) => `https://res.cloudinary.com/demo/image/upload/v1/mochingo/cards/${t}/c${n}.jpg`;
        const saved = await call(`/api/card/${t}/design`, {
            method: 'PUT', bearer: owner.token,
            body: { configs: { nocturne: { images: { collection_1: photo(1), collection_2: photo(2), collection_3: photo(3) } }, muse: { options: { stats: [{ value: '48K', label: 'Followers' }, { value: '5 yrs', label: 'Experience' }] } } } },
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        const read = await call(`/api/card/${t}/design`, { bearer: owner.token });
        assert.equal(read.data.template_settings.nocturne.images.collection_3, photo(3));
        assert.equal(read.data.template_settings.muse.options.stats[0].value, '48K');
        const foreign = await call(`/api/card/${t}/design`, { method: 'PUT', bearer: owner.token, body: { configs: { nocturne: { images: { collection_1: 'https://evil.example.com/x.jpg' } } } } });
        assert.equal(foreign.status, 400, 'only the card\'s own photos are accepted');
    });
});

describe('deleting a template\'s photos', () => {
    it('clears them from the card, refuses a live template and other people\'s cards', async () => {
        const owner = await createUser();
        const other = await createUser();
        const t = 'dq_ph_discard001';
        await createCard(owner.id, t, {});
        const url = `https://res.cloudinary.com/demo/image/upload/v1/mochingo/cards/${t}/portrait1.jpg`;
        await CardProfile.updateOne({ qr_token: t }, { $set: { template_settings: { olive: { images: { portrait: url }, links: [{ id: 'abcd1', label: 'A', kind: 'external', url: 'https://example.com', icon: 'link', visible: true, image: url }] } } } });
        const post = (bearer: string, body: Record<string, unknown>) => call(`/api/card/${t}/discard-photos`, { method: 'POST', bearer, body });
        assert.equal((await post(other.token, { template_key: 'olive' })).status, 404, 'not the owner');
        assert.equal((await post(owner.token, { template_key: 'classic' })).status, 409, 'the live template keeps its photos');
        const ok = await post(owner.token, { template_key: 'olive' });
        assert.equal(ok.status, 200);
        assert.equal(ok.data.removed, 1);
        const saved: any = (await CardProfile.findOne({ qr_token: t }))!.template_settings;
        assert.deepEqual(saved.olive.images, {});
        assert.equal(saved.olive.links[0].image, undefined);
        assert.equal(saved.olive.links[0].label, 'A', 'names and links stay');
    });
});
