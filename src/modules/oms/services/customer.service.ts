import type { IAddress, IOmsCustomer } from '../models/OmsCustomer.js';
import { NO_POSTAL_CODE } from '../constants/order.constants.js';
import { customerRepository, type CustomerTotals } from '../repositories/customer.repository.js';
import { can, type Actor } from '../types/index.js';
import { diff } from '../utils/diff.js';
import { roundMoney } from '../utils/money.js';
import { conflict, notFound, onField } from '../utils/oms-error.js';
import { normalizeWhatsapp } from '../utils/phone.js';
import { parseSort, toPage, type PageQuery } from '../utils/query.js';
import { activityService } from './activity.service.js';

const FIELDS = ['name', 'whatsapp', 'email', 'country', 'state', 'city', 'address', 'postal_code', 'shipping_address', 'type', 'business_name', 'business_category', 'notes'];

export const checkPostalCode = (a: { country: string; postal_code?: string }, field = 'postal_code') => {
    if (!a.postal_code?.trim() && !NO_POSTAL_CODE.includes(a.country)) throw onField(field, 'Enter the PIN / ZIP code', 422);
};

/** A parcel needs every part of it. */
export const checkAddress = (a: IAddress, prefix = '') => {
    if (!a.address) throw onField(`${prefix}address`, 'Enter the complete address', 422);
    if (!a.city) throw onField(`${prefix}city`, 'Enter the city', 422);
    if (!a.state) throw onField(`${prefix}state`, 'Enter the state', 422);
    checkPostalCode(a, `${prefix}postal_code`);
};

/** `none`: no address at all is fine, because this customer picks up at the office. Half an address never is. */
const checkAddresses = (c: IAddress & { shipping_address?: IAddress | null }, none: boolean) => {
    if (!none || c.address || c.city || c.state || c.postal_code) checkAddress(c);
    if (c.shipping_address) checkPostalCode(c.shipping_address, 'shipping_address.postal_code');
};

const totalsView = (rows: CustomerTotals[]) =>
    rows.map((t) => ({
        currency: t.currency, orders: t.orders, purchases: roundMoney(t.purchases, t.currency),
        paid: roundMoney(t.paid, t.currency), outstanding: roundMoney(t.outstanding, t.currency),
    }));

const duplicate = (c: IOmsCustomer) => conflict(`${c.name} is already saved with this WhatsApp number`, { field: 'whatsapp', customer_id: String(c._id), name: c.name });

export const customerService = {
    async list(actor: Actor, q: PageQuery & { search?: string; type?: string; country?: string; sort?: string }) {
        const sort = parseSort(q.sort, { name: 'name', created_at: 'created_at', country: 'country', city: 'city' }, '-created_at');
        const { items, total } = await customerRepository.list(q, sort);
        const totals = can(actor, 'orders.view_amounts') ? await customerRepository.totals(items.map((c) => c._id)) : [];
        return toPage(items.map((c) => ({ ...c, totals: totalsView(totals.filter((t) => String(t.customer) === String(c._id))) })), total, q);
    },

    async lookup(whatsapp: string) {
        const number = normalizeWhatsapp(whatsapp);
        return { whatsapp: number, customer: await customerRepository.findByWhatsapp(number) };
    },

    async get(actor: Actor, id: string) {
        const customer = await customerRepository.findById(id);
        if (!customer) throw notFound('Customer');
        const amounts = can(actor, 'orders.view_amounts');
        const [totals, order_count] = await Promise.all([amounts ? customerRepository.totals([customer._id]) : [], customerRepository.countOrders(id)]);
        return { ...customer, order_count, totals: totalsView(totals) };
    },

    async create(actor: Actor, { no_address = false, ...input }: Partial<IOmsCustomer> & { no_address?: boolean }) {
        const whatsapp = normalizeWhatsapp(input.whatsapp!);
        checkAddresses(input as IOmsCustomer, no_address);
        const existing = await customerRepository.findByWhatsapp(whatsapp);
        if (existing) throw duplicate(existing);
        let created;
        try {
            created = await customerRepository.create({ ...input, whatsapp, created_by: actor.id as any });
        } catch (err: any) {
            // Two employees saved the same number at the same moment: the unique index let only one through.
            const winner = err?.code === 11000 ? await customerRepository.findByWhatsapp(whatsapp) : null;
            throw winner ? duplicate(winner) : err;
        }
        await activityService.log(actor, 'customer.created', { type: 'customer', id: created._id, label: created.name });
        return this.get(actor, String(created._id));
    },

    /** Changes the customer only. Orders keep the address they were made with. */
    async update(actor: Actor, id: string, input: Partial<IOmsCustomer>) {
        const before = await customerRepository.findById(id);
        if (!before) throw notFound('Customer');
        const set = { ...input };
        if (set.whatsapp) {
            set.whatsapp = normalizeWhatsapp(set.whatsapp);
            const other = await customerRepository.findByWhatsapp(set.whatsapp);
            if (other && String(other._id) !== id) throw duplicate(other);
        }
        checkAddresses({ ...before, ...set }, !before.address);
        const after = (await customerRepository.update(id, set))!;
        const changes = diff(before, after, FIELDS);
        if (Object.keys(changes).length) await activityService.log(actor, 'customer.updated', { type: 'customer', id, label: after.name }, changes);
        return this.get(actor, id);
    },
};
