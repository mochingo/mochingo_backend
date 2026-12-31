import { DELAYED_AFTER_DAYS } from '../constants/order.constants.js';
import type { IOmsSettings } from '../models/OmsMeta.js';
import { settingsRepository } from '../repositories/meta.repository.js';
import type { Actor } from '../types/index.js';
import { diff } from '../utils/diff.js';
import { OmsError, onField } from '../utils/oms-error.js';
import { activityService } from './activity.service.js';

/** Settings saved before these options existed do not have them yet. */
const withDefaults = (s: IOmsSettings): IOmsSettings => ({
    ...s, delayed_after_days: s.delayed_after_days ?? DELAYED_AFTER_DAYS, sender_address: s.sender_address ?? '', sender_phone: s.sender_phone ?? '',
});

export const settingsService = {
    async get(): Promise<IOmsSettings> {
        const settings = await settingsRepository.get();
        if (!settings) throw new OmsError('OMS settings are missing. Restart the server.', 500);
        return withDefaults(settings);
    },
    async update(actor: Actor, input: Partial<IOmsSettings>) {
        const before = await this.get();
        const next = { ...before, ...input };
        if (!next.currencies.includes(next.default_currency)) throw onField('default_currency', 'The default currency must be one of the enabled currencies');
        const after = withDefaults((await settingsRepository.update(input))!);
        await activityService.log(actor, 'settings.updated', { type: 'settings', id: 'main', label: 'Settings' }, diff(before, after, Object.keys(input)));
        return after;
    },
};
