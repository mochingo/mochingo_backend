import OmsOrder from '../models/OmsOrder.js';
import { withOrder } from '../services/order-lock.js';

/** After a crash on a MongoDB without transactions: finishes or rolls back stock changes that were cut off half-way. */
export const recoverStockTasks = async (): Promise<void> => {
    const stuck = await OmsOrder.find({ stock_task: { $type: 'object' }, updated_at: { $lt: new Date(Date.now() - 60_000) } }).select('_id').lean();
    for (const order of stuck) {
        // Taking the lock is enough: withOrder settles any open stock task first.
        await withOrder(String(order._id), async () => undefined).catch((err) => console.error('OMS: stock recovery failed:', err?.message));
    }
};
