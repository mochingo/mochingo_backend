import { v2 as cloudinary } from 'cloudinary';
import { ALLOWED_IMAGE_MIME, MAX_IMAGE_BYTES, STORE_MEDIA_ROOT } from '../config/store.config.js';

/**
 * Storage abstraction. Cloudinary today; an S3 implementation can be added later
 * and selected with STORE_STORAGE_PROVIDER without touching any catalog code.
 */
export interface StoredImage {
    provider: 'cloudinary' | 's3';
    public_id: string;
    url: string;
    bytes: number;
    width: number;
    height: number;
    format: string;
}

export interface StorageProvider {
    upload(buffer: Buffer, folder: string): Promise<StoredImage>;
    remove(publicId: string): Promise<void>;
}

export type ImageVariant = 'thumb' | 'medium' | 'full';

cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
});

const cloudinaryProvider: StorageProvider = {
    upload(buffer, folder) {
        return new Promise((resolve, reject) => {
            const stream = cloudinary.uploader.upload_stream(
                {
                    folder,
                    resource_type: 'image',
                    // Cap the stored original at 1600px; the browser already compresses.
                    transformation: [{ width: 1600, height: 1600, crop: 'limit' }, { quality: 'auto' }],
                },
                (error, result) => {
                    if (error || !result) {
                        console.error('Store image upload failed:', error);
                        return reject(new Error('Could not upload the image. Try again.'));
                    }
                    resolve({
                        provider: 'cloudinary',
                        public_id: result.public_id,
                        url: result.secure_url,
                        bytes: result.bytes,
                        width: result.width,
                        height: result.height,
                        format: result.format,
                    });
                }
            );
            stream.end(buffer);
        });
    },
    async remove(publicId) {
        await cloudinary.uploader.destroy(publicId, { resource_type: 'image', invalidate: true });
    },
};

export const getStorageProvider = (): StorageProvider => {
    // 's3' will be wired here after the migration. Until then everything uses Cloudinary.
    return cloudinaryProvider;
};

export const storeMediaFolder = (storeId: string, purpose: string): string =>
    `${STORE_MEDIA_ROOT}/${storeId}/${purpose}`;

/**
 * Builds the URL for a size variant. Cloudinary does it with URL transforms.
 * When the provider becomes S3, variants must be pre-generated at upload time
 * (or served through an image CDN) and this function is the only place to change.
 */
export const mediaUrl = (media: { provider: string; url: string } | null | undefined, variant: ImageVariant = 'full'): string => {
    if (!media) return '';
    if (media.provider === 'cloudinary' && variant !== 'full') {
        const width = variant === 'thumb' ? 400 : 900;
        return media.url.replace('/upload/', `/upload/c_limit,w_${width},q_auto,f_auto/`);
    }
    return media.url;
};

/** Detects the real image type from the file's bytes. Never trust the extension or Content-Type. */
export const sniffImageMime = (buf: Buffer): (typeof ALLOWED_IMAGE_MIME)[number] | null => {
    if (buf.length < 12) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
    return null;
};

export const assertValidImage = (buffer: Buffer | undefined): Buffer => {
    if (!buffer || buffer.length === 0) throw new Error('Choose an image to upload');
    if (buffer.length > MAX_IMAGE_BYTES) throw new Error('Image is too large. The limit is 3 MB per photo.');
    if (!sniffImageMime(buffer)) throw new Error('Only JPEG, PNG or WebP images are allowed');
    return buffer;
};
