import type { ClientSession } from 'mongoose';
import OmsUser, { type IOmsUser } from '../models/OmsUser.js';
import OmsRole, { type IOmsRole } from '../models/OmsRole.js';
import OmsSession from '../models/OmsSession.js';
import type { RoleKey } from '../constants/permissions.js';

export const userRepository = {
    findById: (id: string) => OmsUser.findById(id).lean<IOmsUser>(),
    findByIdWithPassword: (id: string) => OmsUser.findById(id).select('+password_hash').lean<IOmsUser>(),
    findByEmailWithPassword: (email: string) => OmsUser.findOne({ email: email.toLowerCase().trim() }).select('+password_hash').lean<IOmsUser>(),
    list: () => OmsUser.find().sort({ is_active: -1, name: 1 }).lean<IOmsUser[]>(),
    listActive: () => OmsUser.find({ is_active: true }).sort({ name: 1 }).lean<IOmsUser[]>(),
    create: (data: Partial<IOmsUser>) => OmsUser.create(data),
    update: (id: string, set: Partial<IOmsUser>) => OmsUser.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true }).lean<IOmsUser>(),
    countActiveAdmins: () => OmsUser.countDocuments({ role: 'admin', is_active: true }),
};

export const roleRepository = {
    list: () => OmsRole.find().lean<IOmsRole[]>(),
    findByKey: (key: RoleKey) => OmsRole.findOne({ key }).lean<IOmsRole>(),
    setPermissions: (key: RoleKey, permissions: string[]) =>
        OmsRole.findOneAndUpdate({ key }, { $set: { permissions } }, { new: true }).lean<IOmsRole>(),
};

export const sessionRepository = {
    create: (data: Record<string, unknown>) => OmsSession.create(data),
    findActive: (id: string) => OmsSession.exists({ _id: id, revoked_at: null, expires_at: { $gt: new Date() } }),
    findByHash: (hash: string) => OmsSession.findOne({ $or: [{ token_hash: hash }, { previous_hash: hash }] }).lean(),
    /** Compare-and-set, so two requests can never rotate the same token twice. */
    rotate: (id: unknown, currentHash: string, nextHash: string, expiresAt: Date) =>
        OmsSession.findOneAndUpdate(
            { _id: id, token_hash: currentHash, revoked_at: null },
            { $set: { token_hash: nextHash, previous_hash: currentHash, rotated_at: new Date(), expires_at: expiresAt } },
            { new: true }
        ).lean(),
    revoke: (id: unknown) => OmsSession.updateOne({ _id: id, revoked_at: null }, { $set: { revoked_at: new Date() } }),
    revokeAllForUser: (userId: string, exceptId?: string, session?: ClientSession) =>
        OmsSession.updateMany(
            { user: userId, revoked_at: null, ...(exceptId ? { _id: { $ne: exceptId } } : {}) },
            { $set: { revoked_at: new Date() } },
            { session }
        ),
};
