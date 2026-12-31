import type { ClientSession } from 'mongoose';
import type { IItemPart } from '../models/OmsOrder.js';
import type { IOmsProduct, IProductPart } from '../models/OmsProduct.js';
import { productRepository, variantRepository } from '../repositories/catalog.repository.js';
import { materialRepository } from '../repositories/material.repository.js';
import { conflict, onField } from '../utils/oms-error.js';

/** A part with its present name and stock. */
export interface PartView extends IItemPart { stock: number }
export interface PartInput { material?: string | null; variant?: string | null; quantity: number }

export const partName = (p: Pick<IItemPart, 'name' | 'variant_name'>) => [p.name, p.variant_name].filter(Boolean).join(', ');
/** For the activity log: "1 x Wood piece, 1 x NFC card". */
export const partsText = (parts: IItemPart[]) => parts.map((p) => `${p.quantity} x ${partName(p)}`).join(', ');
/** How many can be made from what is there now. */
export const canMake = (parts: PartView[]) => Math.min(...parts.map((p) => Math.floor(Math.max(0, p.stock) / p.quantity)));

/** The parts of each product that is made while packing, by product id. */
export const partsOf = async (products: Pick<IOmsProduct, '_id' | 'parts'>[], session?: ClientSession) => {
    const all = products.flatMap((p) => p.parts ?? []);
    const out = new Map<string, PartView[]>();
    if (!all.length) return out;
    const materials = new Map((await materialRepository.findMany(all.flatMap((p) => p.material ?? []), session)).map((m) => [String(m._id), m]));
    const variants = new Map((await variantRepository.findMany(all.flatMap((p) => p.variant ?? []), session)).map((v) => [String(v._id), v]));
    const owners = new Map((await productRepository.findMany([...variants.values()].map((v) => v.product), session)).map((p) => [String(p._id), p]));
    const view = ({ material, variant, quantity }: IProductPart): PartView[] => {
        const m = material && materials.get(String(material));
        if (m) return [{ material: m._id, product: null, variant: null, name: m.name, variant_name: '', sku: m.name, unit: m.unit, quantity, stock: m.stock }];
        const v = variant && variants.get(String(variant));
        const owner = v && owners.get(String(v.product));
        return v && owner ? [{ material: null, product: owner._id, variant: v._id, name: owner.name, variant_name: v.name, sku: v.sku, unit: 'pieces', quantity, stock: v.stock }] : [];
    };
    for (const p of products) if (p.parts?.length) out.set(String(p._id), p.parts.flatMap(view));
    return out;
};

/** A part must have a stock of its own. That also means parts are never made from parts. */
export const checkParts = async (parts: PartInput[], self?: string) => {
    for (const [i, part] of parts.entries()) {
        const field = `parts.${i}`;
        if (part.material) {
            if (!(await materialRepository.findById(part.material))) throw onField(field, 'This raw material does not exist any more');
            continue;
        }
        const variant = await variantRepository.findById(part.variant!);
        const owner = variant && (await productRepository.findById(variant.product));
        if (!variant || !owner || variant.is_default === owner.has_variants) throw onField(field, 'This product does not exist any more');
        if (String(owner._id) === self) throw onField(field, 'A product cannot be a part of itself');
        if (!owner.track_stock) throw onField(field, `${owner.name} has no stock of its own, so it cannot be a part`);
    }
};

/** Refuses what would leave another product without one of its parts. */
export const assertNoPart = async (variants: unknown[], field?: string) => {
    const user = await productRepository.usingAsPart(variants);
    if (!user) return;
    const message = `This is a part of ${user.name}. Remove it there first.`;
    throw field ? onField(field, message, 409) : conflict(message);
};
