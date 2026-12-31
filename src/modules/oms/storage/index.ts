import { omsConfig } from '../config.js';
import { cloudinaryProvider } from './cloudinary.provider.js';
import { localProvider } from './local.provider.js';
import type { OmsStorageProvider } from './storage-provider.js';

const providers: Record<string, OmsStorageProvider> = { local: localProvider, cloudinary: cloudinaryProvider };

/** Add S3 or another store by implementing OmsStorageProvider and registering it here. */
export const storageFor = (name: string = omsConfig.storageProvider): OmsStorageProvider => {
    const provider = providers[name];
    if (!provider) throw new Error(`Unknown OMS_STORAGE_PROVIDER "${name}"`);
    return provider;
};
