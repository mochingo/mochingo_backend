/** Login "source" keys the frontend is allowed to send. Unknown values are ignored, never stored. */
export const LOGIN_SOURCES = ['free_qr'] as const;
export type LoginSource = (typeof LOGIN_SOURCES)[number];

export interface ConsumerLoginDto {
    credential: string;
    /** Optional: which product flow the user signed in from (e.g. 'free_qr'). */
    source?: LoginSource;
}

export const validateConsumerLoginDto = (data: any): ConsumerLoginDto => {
    if (!data.credential || typeof data.credential !== 'string') {
        throw new Error('Credential is required and must be a string');
    }
    const source = (LOGIN_SOURCES as readonly string[]).includes(data.source)
        ? (data.source as LoginSource)
        : undefined;
    return { credential: data.credential, source };
};
