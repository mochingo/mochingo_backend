import { customerRepository } from '../repositories/customer.repository.js';
import { draftRepository } from '../repositories/draft.repository.js';
import { orderRepository } from '../repositories/order.repository.js';
import { VOID_STATUSES } from '../constants/order.constants.js';
import type { Actor } from '../types/index.js';
import { knownWhatsapp } from '../utils/phone.js';
import { draftScope, visibleTo } from './order-rules.js';

/** An order that was added this long ago can still be the same one, taken by two people. */
export const SAME_ORDER_HOURS = 48;
export interface SameQuery { customer?: string | null; whatsapp?: string; variants: string[]; /** The unfinished order that is being finished: never the same as itself. */ draft?: string }

/**
 * Orders that are probably the one being added: the same customer and at least one of the same products, added in the
 * last two days, or an unfinished order of this customer. Employees also hear about orders they may not open, but then
 * without a link: a parcel sent twice costs more than knowing that the order exists.
 */
export const sameOrders = async (actor: Actor, q: SameQuery) => {
    const customer = q.customer ? await customerRepository.findById(q.customer) : null;
    const whatsapp = customer?.whatsapp ?? knownWhatsapp(q.whatsapp ?? '');
    if (!customer && !whatsapp) return [];
    const who = { $or: [...(customer ? [{ customer: customer._id }] : []), ...(whatsapp ? [{ 'customer_snapshot.whatsapp': whatsapp }] : [])] };
    const found = q.variants.length
        ? await orderRepository.recent({ $and: [who, { status: { $nin: VOID_STATUSES }, 'items.variant': { $in: q.variants }, created_at: { $gte: new Date(Date.now() - SAME_ORDER_HOURS * 3_600_000) } }] }, 5)
        : [];
    const drafts = await draftRepository.list({ ...(q.draft ? { _id: { $ne: q.draft } } : {}), $or: [...(customer ? [{ customer: customer._id }] : []), ...(whatsapp ? [{ whatsapp }] : [])] });
    const [mine, open] = await Promise.all([
        found.length ? orderRepository.recent({ $and: [{ _id: { $in: found.map((o) => o._id) } }, visibleTo(actor)] }, 5) : [],
        drafts.length ? draftRepository.list({ $and: [{ _id: { $in: drafts.map((d) => d._id) } }, draftScope(actor)] }) : [],
    ]);
    const has = (list: { _id: unknown }[], id: unknown) => list.some((x) => String(x._id) === String(id));
    return [
        ...found.map((o) => ({
            kind: 'order' as const, id: has(mine, o._id) ? String(o._id) : null, order_number: o.order_number, status: o.status, pickup: Boolean(o.pickup), created_at: o.created_at,
            created_by_name: o.status_history[0]?.by_name ?? '', products: o.items.filter((i) => q.variants.includes(String(i.variant))).map((i) => [i.product_name, i.variant_name].filter(Boolean).join(' ')),
        })),
        ...drafts.slice(0, 3).map((d) => ({ kind: 'draft' as const, id: has(open, d._id) ? String(d._id) : null, order_number: '', status: null, pickup: false, created_at: d.created_at, created_by_name: d.created_by_name, products: [] })),
    ];
};
