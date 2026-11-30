import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { PermissionScope, isPermissionKey, isUiKey, legacyPermissionKey, permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { getPermissionService, systemKeyOfCode, systemRoleLevel } from '@TenshiJS/rbac/PermissionService';

/**
 * A test double of the roles of PermissionService, for the unit tests (they never reach a database).
 *
 * A role is written the way a 1.x roles.json wrote it (modules with their functions, and screens):
 * "SAMPLE_ITEM" + "GET_ALL" is the permission "sample_item.get_all", the screen "PRODUCTS" is
 * "ui.products". Every permission has the scope "all". Call restoreRoles() (afterAll) to put the real
 * service back.
 */
export interface FakeRole {
    id?: number;
    code: string;
    name?: string;
    description?: string | null;
    is_public?: boolean;
    modules?: Array<{ name: string; function_list: string[] | null }>;
    screens?: Array<{ name: string; function_list?: string[] }>;
}

/** The level of a role that is not a system role. */
export const CUSTOM_LEVEL = 50;

let installed: jest.SpyInstance | null = null;

/** The permission keys of a fake role (a name that is not a valid key gives none). */
export function permissionsOfFakeRole(role: FakeRole): string[] {
    const keys: string[] = [];
    for (const module of role.modules ?? []) {
        for (const action of module?.function_list ?? []) keys.push(legacyPermissionKey(module.name, action));
    }
    for (const screen of role.screens ?? []) keys.push(`ui.${String(screen?.name ?? '').trim().toLowerCase()}`);
    return [...new Set(keys.filter(isPermissionKey))];
}

/** Makes the permission service answer with [roles] (replacing any earlier call). */
export function useRoles(roles: FakeRole[]): void {
    const service = getPermissionService();
    const map = new Map();
    for (const role of roles) {
        const systemKey = systemKeyOfCode(role.code);
        map.set(role.code, {
            id: typeof role.id === 'number' ? role.id : null,
            code: role.code,
            name: String(role.name ?? role.code),
            description: role.description ?? null,
            level: systemRoleLevel(systemKey) ?? CUSTOM_LEVEL,
            systemKey,
            isPublic: role.is_public === true,
            isDefault: systemKey === 'client',
            isOrgAssignable: systemKey === 'client' || systemKey === 'owner',
            permissions: new Map(permissionsOfFakeRole(role).map(key => [key, 'all' as PermissionScope])),
        });
    }
    const declared = permissionCatalog(moduleRegistry.permissions());
    const declaredKeys = new Set(declared.map(entry => entry.key));
    const catalog = [
        ...declared.map(({ key, module, description, scoped }) => ({ key, module, description, scoped })),
        ...roles.flatMap(permissionsOfFakeRole).filter((key, index, all) => !declaredKeys.has(key) && all.indexOf(key) === index)
            .map(key => ({ key, module: 'test', description: null, scoped: !isUiKey(key) })),
    ].sort((a, b) => a.key.localeCompare(b.key));

    installed?.mockRestore();
    installed = jest.spyOn(service as any, 'current').mockResolvedValue({ roles: map, catalog });
}

/** Puts the real permission service back. */
export function restoreRoles(): void {
    installed?.mockRestore();
    installed = null;
    getPermissionService().invalidate();
}
