import { PERMISSIONS, type Permission, type RoleKey } from '../constants/permissions.js';
import type { IOmsUser } from '../models/OmsUser.js';
import { roleRepository, sessionRepository, userRepository } from '../repositories/user.repository.js';
import type { Actor } from '../types/index.js';
import { diff } from '../utils/diff.js';
import { notFound, OmsError, onField } from '../utils/oms-error.js';
import { activityService } from './activity.service.js';
import { effectivePermissions, hashPassword } from './auth.service.js';

const view = async (u: IOmsUser) => ({
    id: String(u._id), name: u.name, email: u.email, phone: u.phone, role: u.role, is_active: u.is_active,
    must_change_password: u.must_change_password, granted_permissions: u.granted_permissions, revoked_permissions: u.revoked_permissions,
    permissions: await effectivePermissions(u), last_login_at: u.last_login_at, created_at: u.created_at,
});

const emailTaken = async (email: string, exceptId?: string) => {
    const found = await userRepository.findByEmailWithPassword(email);
    if (found && String(found._id) !== exceptId) throw onField('email', 'An employee with this email already exists', 409);
};

export const userService = {
    list: async () => Promise.all((await userRepository.list()).map(view)),
    /** For "assign to" and "received by" pickers: names only. */
    options: async () => (await userRepository.listActive()).map((u) => ({ id: String(u._id), name: u.name, role: u.role })),

    async create(actor: Actor, input: { name: string; email: string; phone: string; role: RoleKey; password: string; granted_permissions?: Permission[]; revoked_permissions?: Permission[] }) {
        await emailTaken(input.email);
        const { password, ...rest } = input;
        const user = await userRepository.create({
            ...rest, password_hash: await hashPassword(password), must_change_password: true, created_by: actor.id as any,
        });
        await activityService.log(actor, 'employee.created', { type: 'user', id: user._id, label: user.name }, {
            email: user.email, role: user.role, ...(user.granted_permissions.length ? { granted: user.granted_permissions } : {}), ...(user.revoked_permissions.length ? { revoked: user.revoked_permissions } : {}),
        });
        return view((await userRepository.findById(String(user._id)))!);
    },

    async update(actor: Actor, id: string, input: Partial<IOmsUser>) {
        const before = await userRepository.findById(id);
        if (!before) throw notFound('Employee');
        if (id === actor.id && ((input.role && input.role !== before.role) || input.is_active === false)) {
            throw new OmsError('You cannot change your own role or deactivate yourself');
        }
        const losesAdmin = before.role === 'admin' && before.is_active && ((input.role && input.role !== 'admin') || input.is_active === false);
        if (losesAdmin && (await userRepository.countActiveAdmins()) <= 1) throw new OmsError('There must always be at least one active admin');
        if (input.email) await emailTaken(input.email, id);
        const granted = input.granted_permissions ?? before.granted_permissions;
        const revoked = input.revoked_permissions ?? before.revoked_permissions;
        if (granted.some((p) => revoked.includes(p))) throw new OmsError('A permission cannot be both granted and removed');

        const after = (await userRepository.update(id, input))!;
        if (!after.is_active) await sessionRepository.revokeAllForUser(id);
        const changes = diff(before, after, ['name', 'email', 'phone', 'role', 'is_active', 'granted_permissions', 'revoked_permissions']);
        const access = ['role', 'is_active', 'granted_permissions', 'revoked_permissions'].some((k) => k in changes);
        await activityService.log(actor, access ? 'employee.permissions_changed' : 'employee.updated', { type: 'user', id, label: after.name }, changes);
        return view(after);
    },

    async resetPassword(actor: Actor, id: string, password: string) {
        const user = await userRepository.findById(id);
        if (!user) throw notFound('Employee');
        if (id === actor.id) throw new OmsError('Use "Change password" for your own account');
        await userRepository.update(id, { password_hash: await hashPassword(password), must_change_password: true });
        await sessionRepository.revokeAllForUser(id);
        await activityService.log(actor, 'employee.password_reset', { type: 'user', id, label: user.name });
    },

    async roles() {
        const roles = await roleRepository.list();
        return {
            roles: roles.map((r) => ({ key: r.key, name: r.name, description: r.description, permissions: r.permissions, locked: r.key === 'admin', per_person: r.key === 'all_rounder' })),
            catalogue: Object.entries(PERMISSIONS).map(([key, p]) => ({ key, ...p })),
        };
    },
    async setRolePermissions(actor: Actor, key: string, permissions: Permission[]) {
        if (key === 'admin') throw new OmsError('The Admin role always has every permission');
        if (key === 'all_rounder') throw new OmsError('What an all-rounder can use is chosen for each person');
        const before = await roleRepository.findByKey(key as RoleKey);
        if (!before) throw notFound('Role');
        await roleRepository.setPermissions(key as RoleKey, permissions);
        await activityService.log(actor, 'role.permissions_changed', { type: 'role', id: key, label: before.name }, {
            added: permissions.filter((p) => !before.permissions.includes(p)),
            removed: before.permissions.filter((p) => !permissions.includes(p)),
        });
        return this.roles();
    },
};
