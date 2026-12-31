import { Types } from 'mongoose';
import type { IOmsOrderDraft } from '../models/OmsOrderDraft.js';
import { customerRepository } from '../repositories/customer.repository.js';
import { draftRepository } from '../repositories/draft.repository.js';
import { fileRepository } from '../repositories/meta.repository.js';
import type { Actor } from '../types/index.js';
import { OmsError, onField } from '../utils/oms-error.js';
import { knownWhatsapp } from '../utils/phone.js';
import { activityService } from './activity.service.js';
import { fileService } from './file.service.js';
import { draftScope } from './order-rules.js';

export interface DraftInput { request_id?: string; name: string; whatsapp: string; customer: string | null; variants: string[]; files: string[]; form: Record<string, unknown> }

const gone = () => new OmsError('This unfinished order is not there any more. Somebody finished or deleted it.', 404);
const view = ({ request_id: _r, variants: _v, ...d }: IOmsOrderDraft) => d;
const entity = (d: IOmsOrderDraft) => ({ type: 'order_draft', id: d._id, label: d.name || d.whatsapp });

const content = async (input: DraftInput) => {
    const customer = input.customer ? await customerRepository.findById(input.customer) : null;
    const name = customer?.name ?? input.name;
    const whatsapp = customer?.whatsapp ?? (knownWhatsapp(input.whatsapp) || input.whatsapp);
    if (!name && !whatsapp) throw onField('who', 'Enter the WhatsApp number or the name first', 422);
    return { name, whatsapp, customer: customer?._id ?? null, variants: input.variants.map((v) => new Types.ObjectId(v)), form: input.form };
};

/** Orders that are kept for later. Everybody sees their own; who sees every order also sees every unfinished one. */
export const draftService = {
    list: async (actor: Actor) => (await draftRepository.list(draftScope(actor))).map(view),

    async find(actor: Actor, id: string) {
        const draft = await draftRepository.findOne({ $and: [{ _id: id }, draftScope(actor)] });
        if (!draft) throw gone();
        return draft;
    },
    async get(actor: Actor, id: string) {
        return view(await this.find(actor, id));
    },

    async create(actor: Actor, input: DraftInput): Promise<ReturnType<typeof view>> {
        const again = input.request_id ? await draftRepository.findOne({ request_id: input.request_id, created_by: actor.id }) : null;
        if (again) return this.update(actor, String(again._id), input);
        const set = await content(input);
        await fileService.check(actor, input.files, { order: null });
        const draft = (await draftRepository.create({ ...set, request_id: input.request_id, created_by: actor.id as any, created_by_name: actor.name })).toObject();
        await fileRepository.keepFor(draft._id, input.files);
        await activityService.log(actor, 'order_draft.created', entity(draft));
        return view(draft);
    },

    async update(actor: Actor, id: string, input: DraftInput) {
        await this.find(actor, id);
        const set = await content(input);
        await fileService.check(actor, input.files, { order: null, draft: id });
        const draft = await draftRepository.update(id, set);
        if (!draft) throw gone();
        await fileRepository.keepFor(id, input.files);
        return view(draft);
    },

    async remove(actor: Actor, id: string) {
        const draft = await this.find(actor, id);
        await draftRepository.remove(id);
        await fileRepository.keepFor(id, []);
        await activityService.log(actor, 'order_draft.deleted', entity(draft));
    },
};
