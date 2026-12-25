/**
 * Payment provider contract for Card Studio.
 *
 * A provider does exactly two jobs and knows nothing about subscriptions:
 *   1. createCheckout: start a payment for an order and say what the customer should do next.
 *   2. verifyEvent:    check that a payment result really came from the provider (signature) and
 *                      turn it into a PaymentEvent.
 *
 * Everything that matters (marking the order paid, extending the subscription, stopping duplicates) is done
 * by services/card-order.service.ts, never by a provider. To add Cashfree later: implement this interface in
 * payments/cashfree.provider.ts, register it in payments/index.ts, and call `processPaymentEvent` from a
 * signature-verified webhook route. No other file has to change.
 */

export interface CheckoutOrder {
    id: string;
    order_no: string;
    amount: number;
    currency: string;
}

export interface CheckoutSession {
    provider: string;
    /** The provider's own reference for this checkout. Stored on the order. */
    provider_ref: string;
    /** What the frontend needs to continue (a redirect URL, a signed token, ...). Never contains secrets. */
    client: Record<string, unknown>;
}

export type PaymentOutcome = 'paid' | 'failed' | 'cancelled';

/** A verified payment result, in the same shape whatever the provider is. */
export interface PaymentEvent {
    provider: string;
    order_id: string;
    outcome: PaymentOutcome;
    /** The provider's reference for THIS payment. A paid reference can be used only once. */
    provider_ref: string;
    /** What the provider says was charged. Must equal the order amount or the event is rejected. */
    amount: number;
    mode?: string;
    reason?: string;
    raw?: unknown;
}

export interface PaymentProvider {
    readonly name: string;
    /** false = not usable right now (e.g. the dummy provider outside development/test). */
    isEnabled(): boolean;
    createCheckout(order: CheckoutOrder): Promise<CheckoutSession>;
    /** Throws when the signature or payload is not valid. */
    verifyEvent(input: { order: CheckoutOrder & { provider_ref: string | null }; payload: unknown }): PaymentEvent;
}
