import type { Request } from 'express';
import type { Permission, RoleKey } from '../constants/permissions.js';

/** The signed-in employee, loaded fresh from the database on every request. */
export interface Actor {
    id: string;
    name: string;
    email: string;
    role: RoleKey;
    permissions: Set<Permission>;
    session_id: string;
    must_change_password: boolean;
    ip: string;
}

export type OmsRequest = Request & { oms: Actor };
export const actorOf = (req: Request): Actor => (req as OmsRequest).oms;
export const can = (actor: Actor, permission: Permission): boolean => actor.permissions.has(permission);
