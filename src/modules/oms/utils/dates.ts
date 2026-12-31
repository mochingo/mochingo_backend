import { OmsError } from './oms-error.js';

/** Offset of `timeZone` from UTC, in ms, at the given instant. */
const offsetAt = (at: Date, timeZone: string): number => {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat('en-US', {
            timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
        }).formatToParts(at).map((p) => [p.type, p.value])
    );
    return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(at.getTime() / 1000) * 1000;
};

/** Midnight of a calendar day (YYYY-MM-DD) in the business time zone. */
export const startOfDay = (day: string, timeZone: string): Date => {
    const utc = new Date(`${day}T00:00:00Z`);
    if (Number.isNaN(utc.getTime())) throw new OmsError('Invalid date');
    return new Date(utc.getTime() - offsetAt(utc, timeZone));
};

export const nextDay = (day: string): string => new Date(new Date(`${day}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
export const today = (timeZone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());

export interface DateRange { $gte?: Date; $lt?: Date }

/** Inclusive `from`..`to` in business days. Undefined when neither is given. */
export const dateRange = (from: string | undefined, to: string | undefined, timeZone: string): DateRange | undefined => {
    if (!from && !to) return undefined;
    if (from && to && from > to) throw new OmsError('The start date must be before the end date');
    return { ...(from ? { $gte: startOfDay(from, timeZone) } : {}), ...(to ? { $lt: startOfDay(nextDay(to), timeZone) } : {}) };
};
