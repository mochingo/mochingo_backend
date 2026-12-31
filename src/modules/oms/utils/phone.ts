import { onField } from './oms-error.js';

const DEFAULT_DIAL_CODE = '91';
/** Countries where people often type the local leading 0 after the country code (+971 050…). */
const STRIP_TRUNK_ZERO = ['91', '971', '966', '974', '965', '968', '973', '44', '61', '60', '49', '33'];

/** The canonical number, or nothing while it is not complete yet. */
export const knownWhatsapp = (raw: string): string => {
    try {
        return normalizeWhatsapp(raw);
    } catch {
        return '';
    }
};

/** Turns what an employee types into one canonical E.164 number, so the same person is never stored twice. */
export const normalizeWhatsapp = (raw: string): string => {
    const text = String(raw ?? '').trim();
    let digits = text.replace(/\D/g, '');
    const international = text.startsWith('+') || digits.startsWith('00');
    if (digits.startsWith('00')) digits = digits.slice(2);
    if (!international) {
        const local = digits.replace(/^0/, '');
        if (/^[6-9]\d{9}$/.test(local)) digits = DEFAULT_DIAL_CODE + local;
        else if (!/^91[6-9]\d{9}$/.test(digits)) {
            throw onField('whatsapp', 'Enter the WhatsApp number with its country code, for example +971 50 123 4567');
        }
    }
    const code = STRIP_TRUNK_ZERO.find((c) => digits.startsWith(`${c}0`));
    if (code) digits = code + digits.slice(code.length + 1);
    if (!/^[1-9]\d{7,14}$/.test(digits)) throw onField('whatsapp', 'Enter a valid WhatsApp number');
    if (digits.startsWith('91') && !/^91[6-9]\d{9}$/.test(digits)) throw onField('whatsapp', 'Indian WhatsApp numbers must have 10 digits after +91');
    return `+${digits}`;
};
