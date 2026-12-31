import fs from 'fs';
import path from 'path';
import { omsConfig } from '../config.js';
import { notFound } from '../utils/oms-error.js';
import type { OmsStorageProvider } from './storage-provider.js';

/** Files on the server's disk, outside any public folder. Only the authenticated download route can read them. */
const resolve = (key: string): string => {
    const full = path.resolve(omsConfig.uploadDir, key);
    if (!full.startsWith(omsConfig.uploadDir + path.sep)) throw new Error('Invalid storage key');
    return full;
};

export const localProvider: OmsStorageProvider = {
    name: 'local',
    async save(buffer, key) {
        const full = resolve(key);
        await fs.promises.mkdir(path.dirname(full), { recursive: true });
        await fs.promises.writeFile(full, buffer, { flag: 'wx' });
    },
    async open(key) {
        const full = resolve(key);
        await fs.promises.access(full).catch(() => {
            throw notFound('File');
        });
        return fs.createReadStream(full);
    },
    async remove(key) {
        await fs.promises.rm(resolve(key), { force: true });
    },
};
