import './setup-env.js';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import CardProfile from '../models/CardProfile.js';
import DynamicQR from '../models/DynamicQR.js';
import { CARD_TEMPLATES, LINK_ICONS, MAX_CUSTOM_LINKS, MIN_TEXT_CONTRAST } from '../config/card-studio.config.js';
import { contrastRatio } from '../utils/colour.util.js';
import { baseUrlForTests, call, createUser, createCard, giveSubscription, holdBack, startTestServer, stopTestServer } from './helpers.js';

before(startTestServer);
after(stopTestServer);

const put = (token: string, bearer: string, body: any) => call(`/api/card/${token}/design`, { method: 'PUT', bearer, body: body?.template_key ? { confirm_publish: true, ...body } : body });
const img = (token: string, name = 'a.jpg') => `https://res.cloudinary.com/demo/image/upload/v1/mochingo/cards/${token}/${name}`;
const link = (over: Record<string, unknown> = {}) => ({ label: 'View our menu', icon: 'menu', kind: 'external', url: 'https://example.com/menu', visible: true, ...over });

/** An owner with a card and an active subscription to the given templates. */
const setup = async (token: string, ...templates: string[]) => {
    const owner = await createUser();
    await createCard(owner.id, token);
    for (const t of templates) await giveSubscription(owner.id, t, -1, 300);
    return owner;
};

describe('template registry is consistent', () => {
    it('every template starts with readable text on its background', () => {
        for (const t of CARD_TEMPLATES) {
            const { text, background } = t.defaultTheme;
            if (text && background) assert.ok(contrastRatio(text, background) >= MIN_TEXT_CONTRAST, `${t.key} default text is hard to read`);
        }
    });

    it('everything a template lets the customer set is declared by the template', () => {
        for (const t of CARD_TEMPLATES) {
            for (const key of t.themeKeys) assert.ok(t.defaultTheme[key], `${t.key} has no default ${key}`);
            if (t.capabilities.includes('custom_links')) assert.ok(t.showcase, `${t.key} has links but no showcase section`);
            assert.ok(t.imageSlots.length === 0 || t.capabilities.some((c) => ['cover_photo', 'portrait', 'logo', 'tile_photos'].includes(c)), `${t.key} has photo slots without a photo capability`);
        }
    });

    it('the catalogue sends the editor everything it needs to build itself', async () => {
        const res = await call('/api/card/templates');
        const olive = res.data.templates.find((t: any) => t.key === 'olive');
        assert.deepEqual(olive.default_theme, CARD_TEMPLATES.find((t) => t.key === 'olive')!.defaultTheme);
        assert.equal(olive.image_slots[0].key, 'portrait');
        assert.equal(olive.option_fields[0].key, 'initials');
        assert.equal(olive.link_images, true);
        assert.equal(res.data.link_rules.max_links, MAX_CUSTOM_LINKS);
        assert.deepEqual(res.data.link_rules.showcase_published_templates, ['breeze', 'olive', 'nocturne', 'atlas', 'pulse', 'muse', 'paper'], 'every released template with a showcase has live showcase pages');
    });
});

describe('the editor only accepts what the template supports', () => {
    it('Classic has colours only: no links, photos or options', async () => {
        const owner = await setup('dq_ed_classic01');
        assert.equal((await put('dq_ed_classic01', owner.token, { links: [link()] })).status, 400);
        assert.equal((await put('dq_ed_classic01', owner.token, { images: { cover: img('dq_ed_classic01') } })).status, 400);
        assert.equal((await put('dq_ed_classic01', owner.token, { options: { initials: 'AR' } })).status, 400);
        assert.equal((await put('dq_ed_classic01', owner.token, { theme: { background: '#FFFFFF' } })).status, 400);
        const ok = await put('dq_ed_classic01', owner.token, { theme: { accent: '#1f8f7a' } });
        assert.equal(ok.status, 200);
        assert.equal(ok.data.template_settings.classic.theme.accent, '#1F8F7A');
    });

    it('a template accepts its own options, photos and links and keeps them separate from other templates', async () => {
        const owner = await setup('dq_ed_olive0001', 'olive', 'pulse');
        const t = 'dq_ed_olive0001';
        const saved = await put(t, owner.token, {
            template_key: 'olive',
            theme: { accent: '#2B3A55', background: '#F7F2EA', text: '#1F2A3D' },
            images: { portrait: img(t) },
            options: { initials: 'ar' },
            links: [link({ image: img(t, 'l.jpg') }), link({ label: 'Book', icon: 'calendar', url: 'example.com/book' })],
        });
        assert.equal(saved.status, 200, JSON.stringify(saved.body));
        const olive = saved.data.template_settings.olive;
        assert.equal(olive.options.initials, 'ar');
        assert.equal(olive.links.length, 2);
        assert.equal(olive.links[1].url, 'https://example.com/book', 'a bare address gets https://');
        assert.ok(olive.links.every((l: any) => /^[a-zA-Z0-9_-]{4,40}$/.test(l.id)));

        // Pulse has its own settings; Olive's stay where they were.
        const pulse = await put(t, owner.token, { template_key: 'pulse', options: { waveform: 'dense' }, images: { portrait: img(t, 'p.jpg') } });
        assert.equal(pulse.status, 200);
        assert.equal(pulse.data.template_settings.pulse.options.waveform, 'dense');
        assert.equal(pulse.data.template_settings.olive.options.initials, 'ar');
        assert.equal(pulse.data.template_settings.olive.images.portrait, img(t));

        // An option or photo that belongs to another template is refused.
        assert.equal((await put(t, owner.token, { template_key: 'pulse', options: { initials: 'AR' } })).status, 400);
        assert.equal((await put(t, owner.token, { template_key: 'pulse', images: { cover: img(t) } })).status, 400);
        // Pulse cannot have photos on its links (only Olive can).
        assert.equal((await put(t, owner.token, { template_key: 'pulse', links: [link({ image: img(t) })] })).status, 400);
    });

    it('photo buttons can have their own text style, checked on the server', async () => {
        const owner = await setup('dq_ed_style0001', 'olive', 'pulse');
        const t = 'dq_ed_style0001';
        const style = { font: 'vibes', weight: 'bold', color: '#ffffff', h: 'center', v: 'bottom', size: 'large' };
        const ok = await put(t, owner.token, { template_key: 'olive', links: [link({ text_style: style })] });
        assert.equal(ok.status, 200, JSON.stringify(ok.body));
        assert.deepEqual(ok.data.template_settings.olive.links[0].text_style, { ...style, color: '#FFFFFF' });
        // An empty style is dropped; unknown values are refused.
        const empty = await put(t, owner.token, { template_key: 'olive', links: [link({ text_style: {} })] });
        assert.equal(empty.data.template_settings.olive.links[0].text_style, undefined);
        for (const bad of [{ font: 'comic' }, { color: 'red' }, { h: 'diagonal' }, { v: 'under' }, { size: 'huge' }, { weight: 'heavy' }, 'bold']) {
            assert.equal((await put(t, owner.token, { template_key: 'olive', links: [link({ text_style: bad })] })).status, 400, JSON.stringify(bad));
        }
        // Only templates with photo buttons have it.
        assert.equal((await put(t, owner.token, { template_key: 'pulse', links: [link({ text_style: { size: 'large' } })] })).status, 400);
    });

    it('validates option values: choices, lengths, statistics and addresses', async () => {
        const owner = await setup('dq_ed_valid0001', 'pulse', 'muse', 'atlas', 'olive', 'paper');
        const t = 'dq_ed_valid0001';
        assert.equal((await put(t, owner.token, { template_key: 'pulse', options: { waveform: 'loud' } })).status, 400);
        assert.equal((await put(t, owner.token, { template_key: 'olive', options: { initials: 'ABCD' } })).status, 400);
        assert.equal((await put(t, owner.token, { template_key: 'paper', options: { stickers: ['daisy', 'bomb'] } })).status, 400);
        assert.equal((await put(t, owner.token, { template_key: 'paper', options: { stickers: ['daisy', 'tape'] } })).status, 200);

        const stats = await put(t, owner.token, { template_key: 'muse', options: { border_pattern: 'dots', stats: [{ value: '48K', label: 'Followers' }, { value: '5 yrs', label: 'Experience' }] } });
        assert.equal(stats.status, 200);
        assert.equal(stats.data.template_settings.muse.options.stats[0].label, 'Followers');
        assert.equal((await put(t, owner.token, { template_key: 'muse', options: { stats: [1, 2, 3, 4].map((n) => ({ value: String(n), label: 'x' })) } })).status, 400);
        assert.equal((await put(t, owner.token, { template_key: 'muse', options: { stats: [{ value: '', label: 'Followers' }] } })).status, 400);
        assert.equal((await put(t, owner.token, { template_key: 'muse', options: { stats: [{ value: 'a'.repeat(13), label: 'x' }] } })).status, 400);

        assert.equal((await put(t, owner.token, { template_key: 'atlas', options: { featured_url: 'javascript:alert(1)' } })).status, 400);
        assert.equal((await put(t, owner.token, { template_key: 'atlas', options: { featured_url: 'https://example.com/work' } })).status, 200);

        // An empty value resets an option.
        const reset = await put(t, owner.token, { template_key: 'olive', options: { initials: null } });
        assert.equal(reset.data.template_settings.olive.options.initials, undefined);
    });

    it('links: safe addresses only, icons from the list, limits, and order is kept', async () => {
        const owner = await setup('dq_ed_links0001', 'breeze');
        const t = 'dq_ed_links0001';
        const send = (links: unknown[]) => put(t, owner.token, { template_key: 'breeze', links });
        for (const bad of ['javascript:alert(1)', 'data:text/html;base64,AAAA', 'ftp://example.com', 'https://1111', 'https://intranet', 'https://', '']) {
            assert.equal((await send([link({ url: bad })])).status, 400, `should refuse ${bad}`);
        }
        assert.equal((await send([link({ icon: 'skull' })])).status, 400);
        assert.equal((await send([link({ label: '   ' })])).status, 400);
        assert.equal((await send([link({ label: 'x'.repeat(41) })])).status, 400);
        assert.equal((await send(Array.from({ length: MAX_CUSTOM_LINKS + 1 }, () => link()))).status, 400);
        for (const icon of LINK_ICONS) assert.equal((await send([link({ icon })])).status, 200, icon);

        const ordered = await send([link({ label: 'Second', url: 'tel:+919876543210', icon: 'phone' }), link({ label: 'First', url: 'mailto:hello@example.com', icon: 'mail', visible: false })]);
        assert.deepEqual(ordered.data.template_settings.breeze.links.map((l: any) => l.label), ['Second', 'First']);
        assert.equal(ordered.data.template_settings.breeze.links[1].visible, false);
    });

    it('showcase links are saved for the owner but are never published (no broken links)', async () => {
        const owner = await setup('dq_ed_showcase1', 'breeze');
        const t = 'dq_ed_showcase1';
        const saved = await put(t, owner.token, { template_key: 'breeze', links: [link({ label: 'Menu', kind: 'showcase', url: '' }), link({ label: 'WhatsApp', icon: 'whatsapp', url: 'https://wa.me/919876543210' })] });
        assert.equal(saved.status, 200);
        assert.equal(saved.data.template_settings.breeze.links[0].kind, 'showcase');
        // Classic cannot have a showcase link.
        assert.equal((await put(t, owner.token, { template_key: 'classic', links: [link({ kind: 'showcase', url: '' })] })).status, 400);
    });
});

describe('colours stay readable and photos stay on the card they belong to', () => {
    it('refuses text and background colours that are too close, counting the template defaults', async () => {
        const owner = await setup('dq_ed_contrast1', 'nocturne');
        const t = 'dq_ed_contrast1';
        assert.equal((await put(t, owner.token, { template_key: 'nocturne', theme: { text: '#101828' } })).status, 400, 'dark text on the default dark background');
        assert.equal((await put(t, owner.token, { template_key: 'nocturne', theme: { background: '#F3E7D3' } })).status, 400, 'default light text on a light background');
        assert.equal((await put(t, owner.token, { template_key: 'nocturne', theme: { background: '#FFFFFF', text: '#111111' } })).status, 200);
        assert.equal((await put(t, owner.token, { template_key: 'nocturne', theme: { accent: 'blue' } })).status, 400);
    });

    it('refuses photos that were not uploaded for this card', async () => {
        const owner = await setup('dq_ed_photos001', 'olive');
        const t = 'dq_ed_photos001';
        for (const url of [img('dq_someone_else'), 'https://evil.example.com/a.jpg', 'data:image/png;base64,AAAA', 'http://res.cloudinary.com/demo/mochingo/cards/dq_ed_photos001/a.jpg']) {
            assert.equal((await put(t, owner.token, { template_key: 'olive', images: { portrait: url } })).status, 400, url);
        }
        assert.equal((await put(t, owner.token, { template_key: 'olive', images: { portrait: img(t) } })).status, 200);
        const removed = await put(t, owner.token, { template_key: 'olive', images: { portrait: null } });
        assert.equal(removed.data.template_settings.olive.images.portrait, undefined);
    });
});

describe('ownership and subscriptions are enforced for every editor call', () => {
    it('another customer cannot read, save or upload for a card (same answer as "no such card")', async () => {
        const owner = await setup('dq_ed_owner0001', 'olive');
        const other = await createUser();
        const t = 'dq_ed_owner0001';
        assert.equal((await call(`/api/card/${t}/design`, { bearer: other.token })).status, 404);
        assert.equal((await put(t, other.token, { template_key: 'olive', options: { initials: 'XX' } })).status, 404);
        const form = new FormData();
        form.append('slot', 'portrait');
        form.append('template_key', 'olive');
        form.append('image', new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0])], { type: 'image/jpeg' }), 'a.jpg');
        const res = await fetch(`${baseUrlForTests()}/api/card/${t}/images`, { method: 'POST', headers: { Authorization: `Bearer ${other.token}` }, body: form });
        assert.equal(res.status, 404);
        assert.equal((await call(`/api/card/${t}/design`, { bearer: owner.token })).status, 200);
        assert.equal((await call(`/api/card/${t}/design`)).status, 401);
    });

    it('settings of a template that is locked, expired or revoked cannot be changed', async () => {
        const owner = await setup('dq_ed_access0001', 'olive');
        const t = 'dq_ed_access0001';
        // Locked (never bought).
        assert.equal((await put(t, owner.token, { template_key: 'pulse', options: { waveform: 'calm' } })).status, 403);
        // Expired.
        const expired = await createUser();
        await createCard(expired.id, 'dq_ed_access0002');
        await giveSubscription(expired.id, 'olive', -400, -35);
        const res = await put('dq_ed_access0002', expired.token, { template_key: 'olive', options: { initials: 'AR' } });
        assert.equal(res.status, 403);
        assert.equal(res.body.data.code, 'subscription_expired');
    });

    it('photo uploads need a real image, a valid place on the template and a usable subscription', async () => {
        const owner = await setup('dq_ed_upload001', 'olive');
        const t = 'dq_ed_upload001';
        const send = async (slot: string, template: string, bytes: Uint8Array) => {
            const form = new FormData();
            form.append('slot', slot);
            form.append('template_key', template);
            form.append('image', new Blob([bytes], { type: 'image/jpeg' }), 'a.jpg');
            const res = await fetch(`${baseUrlForTests()}/api/card/${t}/images`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}` }, body: form });
            return { status: res.status, body: (await res.json()) as any };
        };
        const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
        assert.equal((await send('portrait', 'olive', new TextEncoder().encode('<script>alert(1)</script>'))).status, 400);
        assert.equal((await send('cover', 'olive', jpeg)).status, 400, 'Olive has no cover photo');
        assert.equal((await send('portrait', 'pulse', jpeg)).status, 403, 'Pulse is not unlocked');
        assert.equal((await send('portrait', 'nope', jpeg)).status, 400);
    });
});

describe('what visitors receive', () => {
    it('Classic cards keep their colour and send no other template data', async (t0) => {
        t0.after(holdBack('olive'));
        const owner = await setup('dq_ed_public0001', 'olive');
        const t = 'dq_ed_public0001';
        await put(t, owner.token, { theme: { accent: '#1F8F7A' } });
        await put(t, owner.token, { template_key: 'olive', options: { initials: 'AR' }, links: [link()] });
        const res = await call(`/api/card/public/${t}`);
        assert.equal(res.data.template_key, 'classic', 'the draft is not published');
        assert.equal(res.data.design.theme.accent, '#1F8F7A');
        assert.deepEqual(res.data.design.links, []);
        assert.equal(res.data.profile.template_settings, undefined);
    });

    it('a published template sends its visible links; a showcase link only when the page has something to show', async () => {
        const owner = await setup('dq_ed_public0002', 'breeze');
        const t = 'dq_ed_public0002';
        await put(t, owner.token, {
            template_key: 'breeze',
            links: [link({ label: 'Shown' }), link({ label: 'Hidden', visible: false }), link({ label: 'Menu page', kind: 'showcase', url: '' })],
        });
        let res = await call(`/api/card/public/${t}`);
        assert.equal(res.data.template_key, 'breeze');
        assert.deepEqual(res.data.design.links.map((l: any) => l.label), ['Shown'], 'an empty menu is not linked');
        await call(`/api/card/${t}/showcase`, { method: 'POST', bearer: owner.token, body: { template_key: 'breeze', title: 'Coconut latte' } });
        res = await call(`/api/card/public/${t}`);
        assert.deepEqual(res.data.design.links.map((l: any) => l.label), ['Shown', 'Menu page']);
        assert.equal(res.data.design.links[1].url, `/card/${t}/showcase?link=${res.data.design.links[1].id}`, 'the page link names its button, so the page shows only that button\'s items');
        assert.equal(res.data.profile.draft_template_key, undefined);
    });
});

describe('a customer can never change how long their card is valid', () => {
    it('ignores subscription_days, expires_at and activation fields on /setup and on design saves', async () => {
        const owner = await setup('dq_ed_valid0099');
        const t = 'dq_ed_valid0099';
        await DynamicQR.create({ token: t, label: 'x', status: 'assigned', owner_id: owner.id });
        const before = await CardProfile.findOne({ qr_token: t });
        const hacked = await call('/api/card/setup', {
            method: 'POST',
            bearer: owner.token,
            body: { token: t, name: 'Changed', subscription_days: 99999, expires_at: '2099-01-01', is_blocked: false, is_active: true, owner_id: 'x' },
        });
        assert.equal(hacked.status, 200);
        await put(t, owner.token, { theme: { accent: '#111111' }, expires_at: '2099-01-01', subscription_days: 99999 });
        const after = await CardProfile.findOne({ qr_token: t });
        assert.equal(after!.name, 'Changed');
        assert.equal(after!.expires_at.getTime(), before!.expires_at.getTime());
        assert.equal(after!.subscription_days, before!.subscription_days);
        assert.equal(String(after!.owner_id), owner.id);
    });

    it('a new card always gets exactly 365 days, whatever the request says', async () => {
        const owner = await createUser();
        await DynamicQR.create({ token: 'dq_ed_newcard001', label: 'x', status: 'unassigned' });
        const res = await call('/api/card/setup', { method: 'POST', bearer: owner.token, body: { token: 'dq_ed_newcard001', name: 'New', subscription_days: 99999, expires_at: '2099-01-01' } });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        const card = await CardProfile.findOne({ qr_token: 'dq_ed_newcard001' });
        assert.equal(card!.subscription_days, 365);
        const days = (card!.expires_at.getTime() - Date.now()) / 86_400_000;
        assert.ok(days > 364 && days <= 365.01, `got ${days} days`);
    });

    it('the owner endpoint returns the card details the editor needs and nobody else can read them', async () => {
        const owner = await setup('dq_ed_detail0001');
        const res = await call('/api/card/dq_ed_detail0001/design', { bearer: owner.token });
        assert.equal(res.data.profile.name, 'Rahul Menon');
        assert.equal(res.data.profile.mobile_number, '9876543210');
        assert.equal(res.data.is_expired, false);
    });
});

describe('saving several templates at once (the editor\'s Save changes)', () => {
    it('saves every template the customer touched and the selection in one request', async (t0) => {
        t0.after(holdBack('olive', 'pulse'));
        const owner = await setup('dq_ed_multi00001', 'olive', 'pulse');
        const t = 'dq_ed_multi00001';
        const res = await put(t, owner.token, {
            template_key: 'pulse',
            configs: { olive: { options: { initials: 'ab' } }, pulse: { options: { waveform: 'calm' }, theme: { accent: '#FFD27A' } }, classic: { theme: { accent: '#111111' } } },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.data.draft_template_key, 'pulse');
        assert.equal(res.data.template_key, 'classic');
        assert.equal(res.data.template_settings.olive.options.initials, 'ab');
        assert.equal(res.data.template_settings.pulse.options.waveform, 'calm');
        assert.equal(res.data.template_settings.classic.theme.accent, '#111111');
    });

    it('is all or nothing: one invalid or locked template saves nothing', async () => {
        const owner = await setup('dq_ed_multi00002', 'olive');
        const t = 'dq_ed_multi00002';
        const bad = await put(t, owner.token, { template_key: 'olive', configs: { olive: { options: { initials: 'AR' } }, classic: { theme: { accent: 'nope' } } } });
        assert.equal(bad.status, 400);
        const locked = await put(t, owner.token, { configs: { olive: { options: { initials: 'AR' } }, atlas: { options: { featured_title: 'x' } } } });
        assert.equal(locked.status, 403);
        const after = await call(`/api/card/${t}/design`, { bearer: owner.token });
        assert.equal(after.data.template_settings.olive, undefined, 'nothing was saved');
        assert.equal(after.data.draft_template_key, null);
    });
});

describe('profile photo removal', () => {
    it('an explicit empty photo_url removes the photo; leaving it out keeps it', async () => {
        const owner = await setup('dq_ed_photo00001');
        const t = 'dq_ed_photo00001';
        await DynamicQR.create({ token: t, label: 'x', status: 'assigned', owner_id: owner.id });
        await CardProfile.updateOne({ qr_token: t }, { $set: { photo_url: img(t, 'me.jpg') } });
        await call('/api/card/setup', { method: 'POST', bearer: owner.token, body: { token: t, name: 'Kept' } });
        assert.equal((await CardProfile.findOne({ qr_token: t }))!.photo_url, img(t, 'me.jpg'));
        await call('/api/card/setup', { method: 'POST', bearer: owner.token, body: { token: t, name: 'Removed', photo_url: '' } });
        assert.equal((await CardProfile.findOne({ qr_token: t }))!.photo_url, null);
    });
});

describe('saving only settings keeps the template choice', () => {
    it('does not clear a saved draft template when only colours or links are saved', async (t0) => {
        t0.after(holdBack('pulse'));
        const owner = await setup('dq_ed_keepdraft', 'pulse');
        assert.equal((await put('dq_ed_keepdraft', owner.token, { template_key: 'pulse' })).data.draft_template_key, 'pulse');
        const res = await put('dq_ed_keepdraft', owner.token, { configs: { pulse: { theme: { accent: '#9FFAC8' } } } });
        assert.equal(res.status, 200);
        assert.equal(res.data.draft_template_key, 'pulse');
        assert.equal(res.data.template_key, 'classic');
    });
});
