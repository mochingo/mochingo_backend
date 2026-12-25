import { dummyProvider } from './dummy.provider.js';
import { PaymentProvider } from './payment-provider.js';

/** Every provider this server knows about. Cashfree is added here later; it is intentionally not integrated yet. */
const providers: Record<string, PaymentProvider> = {
    [dummyProvider.name]: dummyProvider,
};

export const getProvider = (name: string): PaymentProvider | undefined => providers[name];

/** The provider used for new online orders: the first enabled one. Undefined = online payment unavailable. */
export const activeProvider = (): PaymentProvider | undefined => Object.values(providers).find((p) => p.isEnabled());

export * from './payment-provider.js';
