import { Readable } from 'stream';
import type { ReadableStream } from 'stream/web';
import cloudinary from '../../../utils/cloudinary.util.js';
import { OmsError } from '../utils/oms-error.js';
import type { OmsStorageProvider } from './storage-provider.js';

/**
 * Reuses the backend's Cloudinary account. Files are stored as `raw` + `authenticated`: the original bytes, with no
 * public URL. Downloads go through a short-lived signed URL that only this server sees.
 */
const publicId = (key: string) => `mochingo/oms/${key}`;

export const cloudinaryProvider: OmsStorageProvider = {
    name: 'cloudinary',
    save: (buffer, key) =>
        new Promise((resolve, reject) => {
            const stream = cloudinary.uploader.upload_stream(
                { public_id: publicId(key), resource_type: 'raw', type: 'authenticated', overwrite: false },
                (error, result) => {
                    if (error || !result) {
                        console.error('OMS file upload failed:', error?.message);
                        return reject(new OmsError('Could not store the file. Please try again.', 502));
                    }
                    resolve();
                }
            );
            stream.end(buffer);
        }),
    async open(key) {
        const url = cloudinary.utils.private_download_url(publicId(key), '', {
            resource_type: 'raw', type: 'authenticated', expires_at: Math.floor(Date.now() / 1000) + 60,
        });
        const res = await fetch(url);
        if (!res.ok || !res.body) {
            console.error('OMS file download failed: HTTP', res.status);
            throw new OmsError('Could not load the file', 502);
        }
        return Readable.fromWeb(res.body as ReadableStream);
    },
    async remove(key) {
        await cloudinary.uploader.destroy(publicId(key), { resource_type: 'raw', type: 'authenticated', invalidate: true });
    },
};
