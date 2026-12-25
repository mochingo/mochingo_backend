/**
 * Card Studio: the template registry and the limits that apply to every digital card.
 *
 * This file is the single source of truth for WHICH templates exist and WHAT each one supports.
 * Prices, availability and subscriptions live in the database (see models/CardTemplate*.ts) and can be
 * changed by an admin; this file only provides the defaults used to seed them.
 *
 * Adding a template later = add one entry to CARD_TEMPLATES (and its visual component on the frontend),
 * then run `npm run migrate:card-studio`. The customer editor builds itself from the entry: colours, photos and
 * template-specific options are all declared here.
 */

export const CARD_TEMPLATE_KEYS = ['classic', 'breeze', 'olive', 'nocturne', 'atlas', 'pulse', 'muse', 'paper'] as const;
export type CardTemplateKey = (typeof CARD_TEMPLATE_KEYS)[number];

export const DEFAULT_TEMPLATE_KEY: CardTemplateKey = 'classic';

/** Colours a customer may set. Which of these a template supports is listed in `themeKeys`. */
export const THEME_COLOUR_KEYS = ['accent', 'background', 'text'] as const;
export type ThemeColourKey = (typeof THEME_COLOUR_KEYS)[number];

/** Options a template can support. The editor shows only the controls a template lists. */
export type TemplateCapability =
    | 'profile_photo'
    | 'cover_photo'
    | 'portrait'
    | 'initials'
    | 'logo'
    | 'tile_photos'
    | 'waveform'
    | 'border_pattern'
    | 'stickers'
    | 'stats'
    | 'custom_links'
    | 'showcase';

export interface TemplateShowcaseDefinition {
    /** Section name shown on the card and in the editor, e.g. "Menu", "Projects". */
    label: string;
    /** Label of the second field on an item, e.g. "Category and price", "Location and type". */
    detail_label: string;
    /** Default text of the call-to-action button on an item page. The customer can change it. */
    default_cta: string;
}

/** A photo the customer can upload for a template (cover, portrait, gallery tile...). */
export interface ImageSlotDefinition {
    key: string;
    label: string;
    /** Shape of the frame on the card, shown as a hint in the editor, e.g. "16:9". */
    aspect: string;
    help?: string;
}

/**
 * A template-specific setting. The editor builds its controls from these, and the server validates a saved value
 * against the same definition, so a template can never store an option it does not declare.
 */
export type OptionFieldDefinition =
    | { key: string; label: string; type: 'text'; max: number; format?: 'url' | 'hex'; placeholder?: string; help?: string }
    | { key: string; label: string; type: 'select'; choices: { value: string; label: string }[]; default: string; help?: string }
    | { key: string; label: string; type: 'multiselect'; choices: { value: string; label: string }[]; defaults: string[]; help?: string }
    | { key: string; label: string; type: 'stats'; maxItems: number; valueMax: number; labelMax: number; help?: string };

export interface CardTemplateDefinition {
    key: CardTemplateKey;
    name: string;
    tier: 'free' | 'premium';
    tagline: string;
    /** Which colours the customer can change. */
    themeKeys: ThemeColourKey[];
    /** The colours the template has when the customer has chosen nothing. Text on background must stay readable. */
    defaultTheme: Partial<Record<ThemeColourKey, string>>;
    /** Quick-pick colours per colour, shown in the editor next to the free colour picker. */
    presets: Partial<Record<ThemeColourKey, string[]>>;
    /** Quick-pick colours for the template thumbnail (first one is the default look). */
    palette: string[];
    capabilities: TemplateCapability[];
    imageSlots: ImageSlotDefinition[];
    optionFields: OptionFieldDefinition[];
    /** Links on this template can carry a photo (Olive's photo links). */
    linkImages?: boolean;
    showcase: TemplateShowcaseDefinition | null;
    sortOrder: number;
    /**
     * true once this template's public renderer is released. Until then a customer can unlock it, customise it and
     * CHOOSE it for a card (stored as a draft), but it is never published: the card keeps showing what it showed before.
     * Flip this to true in the phase that releases the template.
     */
    rendererReady: boolean;
}

/** Classic's accent when the customer has not chosen one. The frontend draws the original warm look for exactly this value. */
export const CLASSIC_DEFAULT_ACCENT = '#111111';

export const CARD_TEMPLATES: CardTemplateDefinition[] = [
    {
        key: 'classic',
        name: 'Classic',
        tier: 'free',
        tagline: 'The original contact list',
        themeKeys: ['accent'],
        // The original Classic look (warm page, black Save Contact) is what a card with no saved colour shows.
        // Choosing any other accent tints the whole card with that colour (the lavender design is one example).
        defaultTheme: { accent: CLASSIC_DEFAULT_ACCENT },
        presets: { accent: [CLASSIC_DEFAULT_ACCENT, '#5B2FD0', '#1F8F7A', '#1D2B6B', '#F2683C'] },
        palette: [CLASSIC_DEFAULT_ACCENT, '#5B2FD0', '#1F8F7A', '#1D2B6B', '#F2683C', '#7C4DDB'],
        capabilities: ['profile_photo'],
        imageSlots: [],
        optionFields: [],
        showcase: null,
        sortOrder: 0,
        rendererReady: true,
    },
    {
        key: 'breeze',
        name: 'Breeze',
        tier: 'premium',
        tagline: 'Cover photo and quick links',
        themeKeys: ['accent', 'background', 'text'],
        defaultTheme: { accent: '#0B3D9E', background: '#DCEEFB', text: '#0A2A6B' },
        presets: {
            accent: ['#0B3D9E', '#1F8F7A', '#1D2B6B', '#F2683C', '#111111'],
            background: ['#DCEEFB', '#E7F6EC', '#FDEFE3', '#F3F0FA', '#FFFFFF'],
            text: ['#0A2A6B', '#14342B', '#3B1D0B', '#2B1B54', '#111111'],
        },
        palette: ['#E4F1FC', '#9CCBF2', '#093B99'],
        capabilities: ['cover_photo', 'profile_photo', 'custom_links', 'showcase'],
        imageSlots: [{ key: 'cover', label: 'Cover photo', aspect: '16:9', help: 'A wide photo behind your profile picture.' }],
        optionFields: [],
        showcase: { label: 'Menu', detail_label: 'Category and price', default_cta: 'Ask on WhatsApp' },
        sortOrder: 1,
        rendererReady: true,
    },
    {
        key: 'olive',
        name: 'Olive',
        tier: 'premium',
        tagline: 'Photo links for services',
        themeKeys: ['accent', 'background', 'text'],
        defaultTheme: { accent: '#4A4A22', background: '#F3ECDD', text: '#3F4120' },
        presets: {
            accent: ['#4A4A22', '#1F3D2B', '#5A2A2A', '#2B3A55', '#111111'],
            background: ['#F3ECDD', '#EAE3D2', '#F7F2EA', '#E5E9DC', '#FFFFFF'],
            text: ['#3F4120', '#26361F', '#3A2A1C', '#1F2A3D', '#111111'],
        },
        palette: ['#EFE6D6', '#C2B28F', '#52542A'],
        capabilities: ['portrait', 'initials', 'custom_links', 'showcase'],
        imageSlots: [{ key: 'portrait', label: 'Portrait', aspect: '3:4', help: 'A photo of you, ideally with a plain background.' }],
        optionFields: [{ key: 'initials', label: 'Initials', type: 'text', max: 3, placeholder: 'AR', help: 'Shown in script above your name.' }],
        linkImages: true,
        showcase: { label: 'Projects', detail_label: 'Location and type', default_cta: 'Book a consultation' },
        sortOrder: 2,
        rendererReady: true,
    },
    {
        key: 'nocturne',
        name: 'Nocturne',
        tier: 'premium',
        tagline: 'Monogram and collection',
        themeKeys: ['accent', 'background', 'text'],
        defaultTheme: { accent: '#D9B47F', background: '#0F1626', text: '#F3E7D3' },
        presets: {
            accent: ['#D9B47F', '#C9A24B', '#E8C9C0', '#B8C4D6', '#FFFFFF'],
            background: ['#0F1626', '#14110F', '#101A18', '#1B1230', '#000000'],
            text: ['#F3E7D3', '#FFFFFF', '#E8EEF6', '#F6E9E3', '#D9B47F'],
        },
        palette: ['#0F1626', '#D9B47F', '#F3E7D3'],
        capabilities: ['logo', 'initials', 'tile_photos', 'custom_links', 'showcase'],
        imageSlots: [
            { key: 'logo', label: 'Logo', aspect: '1:1', help: 'A square logo. It is shown in a circle above your name.' },
            { key: 'collection_1', label: 'Collection photo 1', aspect: '3:4' },
            { key: 'collection_2', label: 'Collection photo 2', aspect: '3:4' },
            { key: 'collection_3', label: 'Collection photo 3', aspect: '3:4' },
        ],
        optionFields: [{ key: 'monogram', label: 'Monogram', type: 'text', max: 3, placeholder: 'VK', help: 'Letters shown when you have no logo.' }],
        showcase: { label: 'Collection', detail_label: 'Material or service', default_cta: 'Book a fitting' },
        sortOrder: 3,
        rendererReady: true,
    },
    {
        key: 'atlas',
        name: 'Atlas',
        tier: 'premium',
        tagline: 'Featured work and photo grid',
        themeKeys: ['accent', 'background', 'text'],
        defaultTheme: { accent: '#0F4033', background: '#F5EEE3', text: '#14130F' },
        presets: {
            accent: ['#0F4033', '#1D2B6B', '#5B2FD0', '#8A2D12', '#111111'],
            background: ['#F5EEE3', '#EEF3F1', '#F7EDEA', '#EEF0F7', '#FFFFFF'],
            text: ['#14130F', '#0F4033', '#1D2B6B', '#3B1D0B', '#000000'],
        },
        palette: ['#F2EBE0', '#0F4033', '#F96015'],
        capabilities: ['portrait', 'tile_photos', 'custom_links', 'showcase'],
        imageSlots: [
            { key: 'portrait', label: 'Portrait', aspect: '1:1', help: 'Shown in a soft organic frame.' },
            { key: 'featured', label: 'Featured tile photo', aspect: '3:4' },
            { key: 'gallery_1', label: 'Gallery photo 1', aspect: '1:1' },
            { key: 'gallery_2', label: 'Gallery photo 2', aspect: '1:1' },
            { key: 'gallery_3', label: 'Gallery photo 3', aspect: '1:1' },
        ],
        optionFields: [
            { key: 'featured_title', label: 'Featured tile title', type: 'text', max: 30, placeholder: 'Featured work' },
            { key: 'featured_url', label: 'Featured tile link', type: 'text', max: 300, format: 'url', placeholder: 'https://example.com', help: 'Where the featured tile opens. Leave empty for no link.' },
        ],
        showcase: { label: 'Photo prints', detail_label: 'Location and format', default_cta: 'Request a print' },
        sortOrder: 4,
        rendererReady: true,
    },
    {
        key: 'pulse',
        name: 'Pulse',
        tier: 'premium',
        tagline: 'Bold type and a short link list',
        themeKeys: ['accent', 'background', 'text'],
        defaultTheme: { accent: '#9FFAC8', background: '#0B4A3D', text: '#F2FFF8' },
        presets: {
            accent: ['#9FFAC8', '#FFD27A', '#FF9CB4', '#9CC9FF', '#FFFFFF'],
            background: ['#0B4A3D', '#111827', '#2A1245', '#3B1020', '#000000'],
            text: ['#F2FFF8', '#FFFFFF', '#F5F0FF', '#FFF1F4', '#9FFAC8'],
        },
        palette: ['#0B4A3D', '#9FFAC8', '#FBF3E6'],
        capabilities: ['portrait', 'waveform', 'custom_links', 'showcase'],
        imageSlots: [{ key: 'portrait', label: 'Portrait', aspect: '3:4', help: 'A photo of you, shown in an oval.' }],
        optionFields: [
            {
                key: 'waveform',
                label: 'Waveform',
                type: 'select',
                choices: [
                    { value: 'pulse', label: 'Pulse' },
                    { value: 'dense', label: 'Dense' },
                    { value: 'calm', label: 'Calm' },
                    { value: 'off', label: 'Hidden' },
                ],
                default: 'pulse',
                help: 'The sound-wave line under your photo.',
            },
        ],
        showcase: { label: 'Sessions', detail_label: 'Duration and format', default_cta: 'Request a session' },
        sortOrder: 5,
        rendererReady: true,
    },
    {
        key: 'muse',
        name: 'Muse',
        tier: 'premium',
        tagline: 'Creator profile and media kit',
        themeKeys: ['accent', 'background', 'text'],
        defaultTheme: { accent: '#590F13', background: '#FBF1E2', text: '#3A0A0D' },
        presets: {
            accent: ['#590F13', '#1D2B6B', '#1F3D2B', '#5B2FD0', '#111111'],
            background: ['#FBF1E2', '#F6EEF7', '#EEF4F0', '#F3F6FB', '#FFFFFF'],
            text: ['#3A0A0D', '#1D2B6B', '#1F3D2B', '#2B1B54', '#111111'],
        },
        palette: ['#FBF1E2', '#B07C54', '#590F13'],
        capabilities: ['portrait', 'border_pattern', 'stats', 'custom_links', 'showcase'],
        imageSlots: [{ key: 'portrait', label: 'Portrait', aspect: '4:5' }],
        optionFields: [
            {
                key: 'border_pattern',
                label: 'Border pattern',
                type: 'select',
                choices: [
                    { value: 'leopard', label: 'Leopard' },
                    { value: 'dots', label: 'Dots' },
                    { value: 'stripes', label: 'Stripes' },
                    { value: 'none', label: 'None' },
                ],
                default: 'leopard',
            },
            { key: 'stats', label: 'Your numbers', type: 'stats', maxItems: 3, valueMax: 12, labelMax: 20, help: 'For example 48K Followers. You choose the values and the labels.' },
        ],
        showcase: { label: 'Media kit', detail_label: 'Campaign and format', default_cta: 'Work with me' },
        sortOrder: 6,
        rendererReady: true,
    },
    {
        key: 'paper',
        name: 'Paper',
        tier: 'premium',
        tagline: 'Illustrated portfolio',
        themeKeys: ['accent', 'background', 'text'],
        defaultTheme: { accent: '#CDF34F', background: '#F6EFE0', text: '#1E1E1E' },
        presets: {
            accent: ['#CDF34F', '#FF9CB4', '#9CC9FF', '#FFD27A', '#C9B6FF'],
            background: ['#F6EFE0', '#FFFFFF', '#F3F0FA', '#EAF4EE', '#FBE9E4'],
            text: ['#1E1E1E', '#000000', '#2B1B54', '#14342B', '#3B1D0B'],
        },
        palette: ['#F6EFE0', '#CDF34F', '#222222'],
        capabilities: ['portrait', 'stickers', 'tile_photos', 'custom_links', 'showcase'],
        imageSlots: [
            { key: 'portrait', label: 'Portrait', aspect: '1:1', help: 'Shown like a taped photo print.' },
            { key: 'artwork_1', label: 'Artwork 1', aspect: '4:5' },
            { key: 'artwork_2', label: 'Artwork 2', aspect: '4:5' },
            { key: 'artwork_3', label: 'Artwork 3', aspect: '4:5' },
        ],
        optionFields: [
            {
                key: 'stickers',
                label: 'Stickers',
                type: 'multiselect',
                choices: [
                    { value: 'daisy', label: 'Daisy' },
                    { value: 'sparkle', label: 'Sparkle lines' },
                    { value: 'tape', label: 'Tape' },
                    { value: 'underline', label: 'Scribble underline' },
                ],
                defaults: ['daisy', 'sparkle', 'tape', 'underline'],
            },
        ],
        showcase: { label: 'Portfolio', detail_label: 'Medium', default_cta: 'Commission a piece' },
        sortOrder: 7,
        rendererReady: true,
    },
];

// ─── Links ───────────────────────────────────────────────────────────────────

/** Icons a customer can give a link. The frontend draws each one; an unknown icon is refused. */
export const LINK_ICONS = [
    'link', 'menu', 'map', 'whatsapp', 'phone', 'mail', 'instagram', 'youtube', 'spotify',
    'calendar', 'briefcase', 'globe', 'shop', 'facebook', 'linkedin', 'behance',
] as const;
export const MAX_CUSTOM_LINKS = 8;
export const LINK_LABEL_MAX = 40;
export const LINK_URL_MAX = 500;
/** A link to a template's showcase page is shown to visitors once that template is released and has a visible item. */
export const showcasePagesPublished = (key: string): boolean => {
    const def = CARD_TEMPLATES.find((t) => t.key === key);
    return Boolean(def && def.showcase && def.rendererReady);
};

/** Settings every showcase template shares: the section title and the default enquiry button. Added to each template's own options. */
export const SHOWCASE_OPTION_KEYS = ['showcase_title', 'cta_label', 'cta_url', 'cta_show', 'cta_place', 'cta_shape', 'cta_color', 'cta_text_color', 'cta_font', 'cta_weight', 'cta_size'] as const;
const showcaseOptionFields = (s: TemplateShowcaseDefinition): OptionFieldDefinition[] => [
    { key: 'showcase_title', label: `${s.label} page title`, type: 'text', max: 30, placeholder: s.label, help: 'The heading on your page. Leave empty to use the default.' },
    { key: 'cta_label', label: 'Enquiry button text', type: 'text', max: 40, placeholder: s.default_cta },
    { key: 'cta_url', label: 'Enquiry button address', type: 'text', max: 500, format: 'url', placeholder: 'https://wa.me/919876543210', help: 'Where the button opens. Leave empty to open WhatsApp on your phone number. Each item can use its own.' },
    { key: 'cta_show', label: 'Enquiry button on the page', type: 'select', default: 'show', choices: [{ value: 'show', label: 'Show it' }, { value: 'hide', label: 'Hide it' }], help: 'Hide it if you do not want a button under your list.' },
    { key: 'cta_place', label: 'Where the button sits', type: 'select', default: 'bottom', choices: [{ value: 'top', label: 'Above the list' }, { value: 'bottom', label: 'Below the list' }] },
    { key: 'cta_shape', label: 'Button shape', type: 'select', default: 'auto', choices: [{ value: 'auto', label: 'Original' }, { value: 'pill', label: 'Pill' }, { value: 'rounded', label: 'Rounded' }, { value: 'square', label: 'Square' }] },
    { key: 'cta_color', label: 'Button colour', type: 'text', max: 7, format: 'hex', placeholder: 'Original' },
    { key: 'cta_text_color', label: 'Button text colour', type: 'text', max: 7, format: 'hex', placeholder: 'Automatic' },
    { key: 'cta_font', label: 'Button font', type: 'select', default: 'auto', choices: [{ value: 'auto', label: 'Original' }, { value: 'serif', label: 'Classic serif' }, { value: 'sans', label: 'Clean sans' }, { value: 'script', label: 'Handwritten' }, { value: 'display', label: 'Elegant' }, { value: 'lora', label: 'Book serif' }, { value: 'montserrat', label: 'Modern' }, { value: 'poppins', label: 'Friendly' }, { value: 'oswald', label: 'Tall' }, { value: 'anton', label: 'Poster' }, { value: 'vibes', label: 'Wedding script' }] },
    { key: 'cta_weight', label: 'Button text weight', type: 'select', default: 'bold', choices: [{ value: 'regular', label: 'Normal' }, { value: 'bold', label: 'Bold' }] },
    { key: 'cta_size', label: 'Button size', type: 'select', default: 'medium', choices: [{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }] },
];
for (const t of CARD_TEMPLATES) if (t.showcase) t.optionFields = [...t.optionFields, ...showcaseOptionFields(t.showcase)];
/** Smallest contrast between a template's text and background colours (WCAG AA for body text). */
export const MIN_TEXT_CONTRAST = 4.5;

export const isRendererReady = (key: string): boolean => CARD_TEMPLATES.find((t) => t.key === key)?.rendererReady === true;

export const getTemplateDefinition = (key: string): CardTemplateDefinition | undefined =>
    CARD_TEMPLATES.find((t) => t.key === key);

export const isTemplateKey = (key: unknown): key is CardTemplateKey =>
    typeof key === 'string' && (CARD_TEMPLATE_KEYS as readonly string[]).includes(key);

// ─── Subscriptions ───────────────────────────────────────────────────────────

/** Length of one template subscription term. Independent of the digital card's own 365-day validity. */
export const TEMPLATE_SUBSCRIPTION_DAYS = 365;

/** A customer order that is not paid within this time can no longer be paid (the price may have changed). */
export const PENDING_CARD_ORDER_MINUTES = 30;

/** Longest single period an admin can grant in one go, so a typo cannot create a 3000-year subscription. */
export const MAX_ADMIN_GRANT_DAYS = 3650;

// ─── Showcase limits (enforced by the showcase APIs from Phase 4; configurable per environment) ────────────

const envInt = (name: string, fallback: number): number => {
    const n = Number(process.env[name]);
    return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const CARD_LIMITS = {
    showcaseItemsPerCardTemplate: envInt('CARD_SHOWCASE_MAX_ITEMS', 20),
    imagesPerShowcaseItem: envInt('CARD_SHOWCASE_MAX_IMAGES', 5),
};

// ─── Environment guards ──────────────────────────────────────────────────────

/**
 * True only when NODE_ENV is explicitly "development" or "test". An unset or any other value (including
 * "production" and "staging") counts as NOT safe, so a deployment that forgets NODE_ENV fails closed.
 */
export const isDevOrTestEnv = (): boolean => {
    const mode = process.env.NODE_ENV;
    return mode === 'development' || mode === 'test';
};

/**
 * The dummy payment gateway marks an order paid without money changing hands, so it must never run in
 * production. It is on only in development/test, and can be switched off there with CARD_DUMMY_PAYMENTS=false.
 */
export const dummyCardPaymentsEnabled = (): boolean => {
    if (process.env.NODE_ENV === 'production') return false;
    if (!isDevOrTestEnv()) return false;
    return process.env.CARD_DUMMY_PAYMENTS !== 'false';
};
