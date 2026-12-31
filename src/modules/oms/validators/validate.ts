import Joi from 'joi';
import type { Request, Response, NextFunction } from 'express';
import { CURRENCY_CODES } from '../constants/order.constants.js';
import { OmsError } from '../utils/oms-error.js';

/** Plain words. The part before the colon is only shown where the message is not standing right under its field. */
const MESSAGES = {
    'any.required': '{{#label}}: this is needed',
    'any.only': '{{#label}}: choose one of the options',
    'any.invalid': '{{#label}}: this cannot be used here',
    'string.base': '{{#label}}: this is needed',
    'string.empty': '{{#label}}: this is needed',
    'string.min': '{{#label}}: at least {{#limit}} characters',
    'string.max': '{{#label}}: at most {{#limit}} characters',
    'string.length': '{{#label}}: choose a valid option',
    'string.hex': '{{#label}}: choose a valid option',
    'string.email': '{{#label}}: enter a valid email address',
    'number.base': '{{#label}}: enter a number',
    'number.unsafe': '{{#label}}: this number is too large',
    'number.integer': '{{#label}}: enter a whole number',
    'number.min': '{{#label}}: enter {{#limit}} or more',
    'number.max': '{{#label}}: enter {{#limit}} or less',
    'number.greater': '{{#label}}: enter more than {{#limit}}',
    'array.min': '{{#label}}: at least {{#limit}} needed',
    'array.max': '{{#label}}: at most {{#limit}} allowed',
    'array.unique': '{{#label}}: this is there twice',
    'date.base': '{{#label}}: enter a valid date',
    'date.format': '{{#label}}: enter a valid date',
};
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Checks and cleans one part of the request. Unknown fields are dropped, so nothing a client invents reaches the database.
 * The parsed value is stored on `req.valid`; controllers read only from there.
 */
export const validate =
    (part: 'body' | 'query', schema: Joi.ObjectSchema) =>
    (req: Request, _res: Response, next: NextFunction): void => {
        const { value, error } = schema.validate(req[part] ?? {}, { abortEarly: false, stripUnknown: true, convert: true, messages: MESSAGES, errors: { label: 'key', wrap: { label: false } } });
        if (error) {
            const details = error.details.map((d) => {
                const label = `${d.context?.label}: `;
                const own = d.message.startsWith(label) ? capital(d.message.slice(label.length)) : d.message.replace(/"/g, '');
                return { field: d.path.join('.'), message: own, full: d.message.startsWith(label) ? capital(d.message.replace(/_/g, ' ')) : own };
            });
            return next(new OmsError(details[0].full, 422, details.map(({ field, message }) => ({ field, message }))));
        }
        (req as any).valid = { ...(req as any).valid, [part]: value };
        next();
    };

export const bodyOf = <T = any>(req: Request): T => (req as any).valid.body as T;
export const queryOf = <T = any>(req: Request): T => (req as any).valid.query as T;

export const objectId = () => Joi.string().hex().length(24);
export const text = (max: number) => Joi.string().trim().max(max).allow('');
export const amount = () => Joi.number().min(0).max(1_000_000_000);
export const currency = () => Joi.string().uppercase().valid(...CURRENCY_CODES);
export const day = () => Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/).messages({ 'string.pattern.base': '{{#label}}: enter a valid date' });

/** Accepts "mochingo.com/x" and returns "https://mochingo.com/x". Anything but http(s) is refused. */
export const link = () =>
    Joi.string().trim().max(2000).allow('').custom((value: string, helpers) => {
        if (!value) return '';
        try {
            const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
            if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.includes('.')) return helpers.error('link.invalid');
            return url.toString();
        } catch {
            return helpers.error('link.invalid');
        }
    }).messages({ 'link.invalid': '{{#label}}: enter a valid web link, for example https://mochingo.com' });

export const paging = {
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    search: Joi.string().trim().max(120).allow(''),
    sort: Joi.string().max(60),
};
export const dates = { from: day(), to: day() };
