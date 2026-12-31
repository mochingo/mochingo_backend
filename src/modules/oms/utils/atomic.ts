import mongoose, { type ClientSession } from 'mongoose';

let supported: Promise<boolean> | null = null;

/** Transactions need a replica set or a sharded cluster. A standalone MongoDB (typical local setup) has neither. */
export const transactionsSupported = (): Promise<boolean> => {
    supported ??= mongoose.connection
        .db!.admin()
        .command({ hello: 1 })
        .then((h) => Boolean(h.setName) || h.msg === 'isdbgrid')
        .catch(() => {
            supported = null;
            return false;
        });
    return supported;
};

/**
 * Runs `work` in a transaction when the deployment has them. On a standalone server `work` gets no session and the
 * calling service is responsible for ordering its writes so that a crash leaves a recoverable state.
 */
export const runAtomic = async <T>(work: (session?: ClientSession) => Promise<T>): Promise<T> => {
    if (!(await transactionsSupported())) return work(undefined);
    const session = await mongoose.startSession();
    try {
        let result!: T;
        await session.withTransaction(async () => {
            result = await work(session);
        });
        return result;
    } finally {
        await session.endSession();
    }
};
