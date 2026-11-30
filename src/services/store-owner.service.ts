import mongoose from 'mongoose';
import Store, { IStore } from '../models/Store.js';
import User from '../models/User.js';
import { serializeStore } from './store-view.service.js';

export const storeOwnerService = {
    /**
     * The owner's stores. Stores that admin set up for this Google email are linked
     * the first time the owner asks for their list after signing in.
     */
    async listMine(userId: string) {
        const user = await User.findById(userId).select('email').lean();
        if (!user) throw new Error('User not found');
        await Store.updateMany({ owner_id: null, invited_email: user.email.toLowerCase() }, { $set: { owner_id: userId } });
        const stores = await Store.find({ owner_id: userId }).sort({ created_at: 1 });
        return Promise.all(stores.map((s) => serializeStore(s, { viewer: 'owner', withUsage: true })));
    },

    async findOwned(userId: string, storeId: string): Promise<IStore | null> {
        if (!mongoose.isValidObjectId(storeId)) return null;
        return Store.findOne({ _id: storeId, owner_id: userId });
    },

    async detail(store: IStore) {
        return serializeStore(store, { viewer: 'owner', withUsage: true });
    },
};
