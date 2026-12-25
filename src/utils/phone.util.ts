/** A WhatsApp chat address for a phone number as customers type it. A bare 10-digit number is treated as Indian (+91). */
export const whatsappUrl = (phone: string | undefined | null, text?: string): string | null => {
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (digits.length < 10) return null;
    const full = digits.length === 10 ? `91${digits}` : digits.replace(/^0+/, '');
    return `https://wa.me/${full}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
};
