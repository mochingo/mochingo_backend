import { fileRepository } from '../repositories/meta.repository.js';
import { storageFor } from '../storage/index.js';

const HOUR = 3_600_000;
let lastRun = 0;

/** Deletes uploads that were never attached to an order or product within a day. Runs at most once an hour. */
export const purgeAbandonedFiles = async (): Promise<void> => {
    if (Date.now() - lastRun < HOUR) return;
    lastRun = Date.now();
    try {
        for (const file of await fileRepository.abandoned(new Date(Date.now() - 24 * HOUR))) {
            await storageFor(file.provider).remove(file.storage_key);
            await fileRepository.remove(file._id);
        }
    } catch (err: any) {
        console.error('OMS: clean-up of unused files failed:', err?.message);
    }
};
