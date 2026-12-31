/** An error whose message is safe to show to the employee. */
export class OmsError extends Error {
    constructor(message: string, public status = 400, public details: unknown = null) {
        super(message);
    }
}
/** An error that belongs to one input. The form shows the message right under it. */
export const onField = (field: string, message: string, status = 400, details: Record<string, unknown> = {}) => new OmsError(message, status, { ...details, field });
export const notFound = (what: string) => new OmsError(`${what} not found`, 404);
export const forbidden = (message = 'You do not have permission to do this') => new OmsError(message, 403);
export const conflict = (message: string, details: unknown = null) => new OmsError(message, 409, details);
