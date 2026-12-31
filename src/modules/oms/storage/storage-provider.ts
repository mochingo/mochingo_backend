import type { Readable } from 'stream';

/** Where production files live. Order code only ever sees this interface. */
export interface OmsStorageProvider {
    readonly name: string;
    save(buffer: Buffer, key: string, mime: string): Promise<void>;
    open(key: string): Promise<Readable>;
    remove(key: string): Promise<void>;
}
