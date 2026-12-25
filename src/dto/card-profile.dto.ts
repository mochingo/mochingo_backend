import Joi from 'joi';

export interface SetupCardProfileDto {
    token: string;
    name?: string;
    role?: string;
    mobile_number?: string;
    email?: string;
    website?: string;
    instagram?: string;
    location?: string;
    photo_url?: string;
}

// Length caps keep a card from being used to store large amounts of data. Existing cards are unaffected;
// the limits apply only when a card is saved.
export const setupCardProfileSchema = Joi.object({
    token: Joi.string().max(60).required(),
    name: Joi.string().max(120).allow('', null).optional(),
    role: Joi.string().max(120).allow('', null).optional(),
    mobile_number: Joi.string().max(30).allow('', null).optional(),
    email: Joi.string().max(160).allow('', null).optional(),
    website: Joi.string().max(200).allow('', null).optional(),
    instagram: Joi.string().max(100).allow('', null).optional(),
    location: Joi.string().max(200).allow('', null).optional(),
    photo_url: Joi.string().max(3_000_000).allow('', null).optional(),
}).options({ stripUnknown: true });

export const validateSetupCardProfileDto = (data: any): SetupCardProfileDto => {
    const { error, value } = setupCardProfileSchema.validate(data);
    if (error) {
        throw new Error(`Validation Error: ${error.details.map((x) => x.message).join(', ')}`);
    }
    return value;
};
