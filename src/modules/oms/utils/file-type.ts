import path from 'path';

const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString('latin1');
const isZip = (b: Buffer) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const isPdf = (b: Buffer) => ascii(b, 0, 5) === '%PDF-';
const isJpeg = (b: Buffer) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
/** Binary STL is 84 bytes + 50 per triangle. ASCII STL starts with "solid". */
const isStl = (b: Buffer) => ascii(b, 0, 5) === 'solid' || (b.length >= 84 && b.length === 84 + b.readUInt32LE(80) * 50);

interface FileKind { mime: string; matches: (b: Buffer) => boolean; image?: boolean }

/** Extension → what the bytes must look like. The browser's claimed type is ignored. */
const KINDS: Record<string, FileKind> = {
    '.jpg': { mime: 'image/jpeg', matches: isJpeg, image: true },
    '.jpeg': { mime: 'image/jpeg', matches: isJpeg, image: true },
    '.png': { mime: 'image/png', matches: (b) => ascii(b, 0, 8) === '\x89PNG\r\n\x1a\n', image: true },
    '.webp': { mime: 'image/webp', matches: (b) => ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP', image: true },
    '.gif': { mime: 'image/gif', matches: (b) => ascii(b, 0, 4) === 'GIF8', image: true },
    '.svg': { mime: 'image/svg+xml', matches: (b) => /<svg[\s>]/i.test(ascii(b, 0, 4096)) },
    '.pdf': { mime: 'application/pdf', matches: isPdf },
    '.ai': { mime: 'application/postscript', matches: (b) => isPdf(b) || ascii(b, 0, 4) === '%!PS' },
    '.eps': { mime: 'application/postscript', matches: (b) => ascii(b, 0, 4) === '%!PS' || b.readUInt32BE(0) === 0xc5d0d3c6 },
    '.psd': { mime: 'image/vnd.adobe.photoshop', matches: (b) => ascii(b, 0, 4) === '8BPS' },
    '.stl': { mime: 'model/stl', matches: isStl },
    '.3mf': { mime: 'model/3mf', matches: isZip },
};

export const ALLOWED_EXTENSIONS = Object.keys(KINDS);

export const detectFile = (name: string, buffer: Buffer): { ext: string; mime: string; image: boolean } | null => {
    const ext = path.extname(name).toLowerCase();
    const kind = KINDS[ext];
    if (!kind || buffer.length < 12 || !kind.matches(buffer)) return null;
    return { ext, mime: kind.mime, image: Boolean(kind.image) };
};

/** Safe to open inside the browser. SVG is not (it can carry scripts), so it is always a download. */
export const INLINE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
