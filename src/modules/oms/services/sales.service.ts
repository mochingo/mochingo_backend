import type { IOmsOrderSource, IOmsSalesPerson } from '../models/OmsSales.js';
import { orderSourceRepository, salesPersonRepository } from '../repositories/sales.repository.js';
import { can, type Actor } from '../types/index.js';
import { diff } from '../utils/diff.js';
import { roundMoney } from '../utils/money.js';
import { nameKey } from '../utils/name-key.js';
import { notFound, onField } from '../utils/oms-error.js';
import { activityService } from './activity.service.js';

interface Repository<T> {
    list(): PromiseLike<T[]>;
    findById(id: unknown): PromiseLike<T | null>;
    create(data: Partial<T>): Promise<T>;
    update(id: string, set: Partial<T>): PromiseLike<T | null>;
}

/** A short list the admin keeps. Entries are switched off instead of deleted, because old orders point to them. */
const adminList = <T extends IOmsOrderSource>(repo: Repository<T>, what: string, entity: string, field: string, audited: string[]) => {
    const view = ({ name_key: _k, ...rest }: T) => rest;
    const duplicate = (err: any): never => {
        throw err?.code === 11000 ? onField('name', `This ${what} is already in the list`, 409) : err;
    };
    return {
        list: async () => (await repo.list()).map(view),
        async create(actor: Actor, input: Partial<T>) {
            const made = await repo.create({ ...input, name_key: nameKey(input.name!) }).catch(duplicate);
            await activityService.log(actor, `${entity}.created`, { type: entity, id: made._id, label: made.name }, Object.fromEntries(audited.map((f) => [f, (made as any)[f]])));
            return view(made);
        },
        async update(actor: Actor, id: string, input: Partial<T>) {
            const before = await repo.findById(id);
            if (!before) throw notFound(what[0].toUpperCase() + what.slice(1));
            const after = (await Promise.resolve(repo.update(id, { ...input, ...(input.name ? { name_key: nameKey(input.name) } : {}) })).catch(duplicate))!;
            await activityService.log(actor, `${entity}.updated`, { type: entity, id, label: after.name }, diff(before, after, audited));
            return view(after);
        },
        /** The entry an order is about to use. */
        async pick(id: string): Promise<T> {
            const found = await repo.findById(id);
            if (!found?.is_active) throw onField(field, `Choose an active ${what}`);
            return found;
        },
    };
};

export const orderSourceService = adminList<IOmsOrderSource>(orderSourceRepository, 'order source', 'order_source', 'source', ['name', 'is_active']);
const persons = adminList<IOmsSalesPerson>(salesPersonRepository, 'sales person', 'sales_person', 'sales_person', ['name', 'incentive_percent', 'is_active']);
export const salesPersonService = {
    ...persons,
    /** Everybody who takes orders needs the names. The percentages are only for people who may see earnings. */
    async listFor(actor: Actor) {
        const all = await persons.list();
        return can(actor, 'reports.incentives') ? all : all.map(({ incentive_percent: _p, ...p }) => p);
    },
};

/** What a sales person earns with one order: a share of the products after discount. Shipping is not part of it. */
export const incentiveAmount = (currency: string, finalProductAmount: number, percent: number) => roundMoney((finalProductAmount * percent) / 100, currency);

/** Names for orders, which only store ids: a corrected name is right on every order at once. */
export const salesNames = async () => {
    const names = new Map([...(await persons.list()), ...(await orderSourceService.list())].map((x) => [String(x._id), x.name]));
    return (id: unknown) => names.get(String(id)) ?? '';
};
