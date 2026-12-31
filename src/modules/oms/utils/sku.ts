/** "Métal NFC card" becomes ["METAL", "NFC", "CARD"]. */
const parts = (text: string): string[] => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);

/** A short code people can read: "Metal NFC card" → MET-NFC-CAR. Names without Latin letters get PRD. */
export const productSku = (name: string): string => parts(name).slice(0, 6).map((w) => w.slice(0, 3)).join('-') || 'PRD';
/** The product's SKU with the variant's values: MET-NFC-CAR-BLACK. */
export const variantSku = (base: string, values: string[]): string =>
    [base.slice(0, 30), ...values.map((v) => parts(v).join('').slice(0, 8)).filter(Boolean)].join('-').slice(0, 54);
/** Adds -2, -3 … until nobody uses the SKU yet. */
export const freeSku = async (base: string, taken: (sku: string) => boolean | Promise<boolean>): Promise<string> => {
    for (let n = 1; ; n++) {
        const sku = n === 1 ? base : `${base}-${n}`;
        if (!(await taken(sku))) return sku;
    }
};
