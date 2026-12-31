import type { ClientSession } from 'mongoose';
import { activityRepository } from '../repositories/meta.repository.js';
import type { Actor } from '../types/index.js';
import { containsRegex, toPage, type PageQuery } from '../utils/query.js';
import { dateRange } from '../utils/dates.js';
import { settingsService } from './settings.service.js';

interface Entity { type: string; id: unknown; label?: string }

export const activityService = {
    /**
     * Inside a transaction the log is part of it. Outside one the business change is already saved, so a logging failure is
     * reported on the server instead of telling the employee that their change failed.
     */
    async log(actor: Pick<Actor, 'id' | 'name' | 'ip'>, action: string, entity: Entity, changes: Record<string, unknown> = {}, session?: ClientSession) {
        const entry = {
            employee: actor.id as any, employee_name: actor.name, ip: actor.ip, action,
            entity_type: entity.type, entity_id: String(entity.id), entity_label: entity.label ?? '', changes,
        };
        if (session) return activityRepository.add(entry, session);
        try {
            await activityRepository.add(entry);
        } catch (err) {
            console.error(`OMS audit log could not be written (${action} ${entity.type} ${String(entity.id)}):`, err);
        }
    },

    async list(q: PageQuery & { from?: string; to?: string; employee?: string; action?: string; entity_type?: string; entity_id?: string; search?: string }) {
        const { timezone } = await settingsService.get();
        const filter: Record<string, unknown> = {};
        const range = dateRange(q.from, q.to, timezone);
        if (range) filter.at = range;
        if (q.employee) filter.employee = q.employee;
        if (q.action) filter.action = q.action;
        if (q.entity_type) filter.entity_type = q.entity_type;
        if (q.entity_id) filter.entity_id = q.entity_id;
        if (q.search?.trim()) {
            const rx = containsRegex(q.search);
            filter.$or = [{ entity_label: rx }, { employee_name: rx }, { action: rx }];
        }
        const { items, total } = await activityRepository.list(filter, q);
        return { ...toPage(items, total, q), actions: (await activityRepository.actions()).sort() };
    },

    /** An order's own timeline. Money is left out for people who may not see it. */
    async forOrder(orderId: string, includeAmounts: boolean, includeCosts: boolean) {
        const filter: Record<string, unknown> = { entity_type: 'order', entity_id: orderId };
        if (!includeAmounts) filter.action = { $in: ['order.status_changed', 'order.assigned', 'order.packing_note', 'order.inspected'] };
        else if (!includeCosts) filter.action = { $ne: 'shipping.expense_updated' };
        return (await activityRepository.list(filter, { page: 1, limit: 100 })).items.map(({ ip: _ip, ...log }) => log);
    },
};
