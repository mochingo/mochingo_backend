import { OmsError } from './oms-error.js';

export interface PageQuery { page: number; limit: number }
export interface Page<T> { items: T[]; total: number; page: number; limit: number; pages: number }

export const toPage = <T>(items: T[], total: number, q: PageQuery): Page<T> => ({
    items, total, page: q.page, limit: q.limit, pages: Math.max(1, Math.ceil(total / q.limit)),
});

export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const containsRegex = (s: string): RegExp => new RegExp(escapeRegex(s.trim()), 'i');

/** `field` or `-field`, checked against a whitelist. `_id` is added so paging is stable. */
export const parseSort = (raw: string | undefined, allowed: Record<string, string>, fallback: string): Record<string, 1 | -1> => {
    const value = raw || fallback;
    const field = allowed[value.replace(/^-/, '')];
    if (!field) throw new OmsError(`Cannot sort by "${value.replace(/^-/, '')}"`);
    const dir = value.startsWith('-') ? -1 : 1;
    return field === '_id' ? { _id: dir } : { [field]: dir, _id: dir };
};
