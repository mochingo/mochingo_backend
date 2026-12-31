import type { OrderDoc } from '../models/OmsOrder.js';
import { courierRepository } from '../repositories/meta.repository.js';
import { startOfDay } from '../utils/dates.js';
import { onField } from '../utils/oms-error.js';
import { pastDay } from './order-rules.js';

export interface ShippingInput {
    courier?: string;
    tracking_id?: string;
    tracking_url?: string;
    shipped_at?: string;
    expected_delivery_at?: string | null;
    delivered_at?: string;
    notes?: string;
}

/** Writes courier and tracking details onto the order. The caller saves it. */
export const applyShipping = async (order: OrderDoc, input: ShippingInput, timeZone: string) => {
    const s = order.shipping;
    let template = '';
    if (input.courier || s.courier) {
        const courier = await courierRepository.findById(input.courier ?? s.courier);
        if (input.courier) {
            if (!courier) throw onField('courier', 'Choose a valid courier company');
            if (!courier.is_active && String(s.courier) !== input.courier) throw onField('courier', `${courier.name} is deactivated`);
            s.courier = courier._id;
            s.courier_name = courier.name;
        }
        template = courier?.tracking_url_template ?? '';
    }
    const trackingChanged = input.tracking_id !== undefined && input.tracking_id !== s.tracking_id;
    if (input.tracking_id !== undefined) s.tracking_id = input.tracking_id;
    if (input.tracking_url) s.tracking_url = input.tracking_url;
    else if (trackingChanged || input.courier || input.tracking_url === '') {
        s.tracking_url = template && s.tracking_id ? template.split('{tracking_id}').join(encodeURIComponent(s.tracking_id)) : '';
    }
    if (input.shipped_at) s.shipped_at = pastDay(input.shipped_at, timeZone, 'The shipping date', 'shipped_at');
    if (input.expected_delivery_at !== undefined) s.expected_delivery_at = input.expected_delivery_at ? startOfDay(input.expected_delivery_at, timeZone) : null;
    if (input.delivered_at) s.delivered_at = pastDay(input.delivered_at, timeZone, 'The delivery date', 'delivered_at');
    if (input.notes !== undefined) s.notes = input.notes;
    const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(d);
    if (s.shipped_at && s.delivered_at && day(s.delivered_at) < day(s.shipped_at)) throw onField('delivered_at', 'The delivery date cannot be before the shipping date');
};
