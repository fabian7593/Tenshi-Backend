import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { bumpStamp } from '@TenshiJS/cache/VersionStamps';
import { getPermissionService } from '@TenshiJS/rbac/PermissionService';

/**
 * Gives [keys] to the role [roleCode] in the database for one test run (the roles live in the
 * database, roles.json is only the seed). The permissions that do not exist are created (module
 * "test"). Returns the cleanup: it removes only what this call added.
 */
export async function grantForTest(roleCode: string, keys: string[], scope: 'own' | 'all' = 'all'): Promise<() => Promise<void>> {
    const ds = await Database.getInstance();
    const [role] = await ds.query('SELECT id FROM roles WHERE code = ? AND is_deleted = 0', [roleCode]);
    if (!role) throw new Error(`The role ${roleCode} is not in the database`);
    const createdPermissions: string[] = [];
    const addedGrants: number[] = [];
    for (const key of keys) {
        const inserted = await ds.query("INSERT IGNORE INTO permissions (code, module, description, is_scoped) VALUES (?, 'test', 'test run', 1)", [key]);
        if (Number(inserted?.affectedRows) === 1) createdPermissions.push(key);
        const [permission] = await ds.query('SELECT id FROM permissions WHERE code = ?', [key]);
        const granted = await ds.query('INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) VALUES (?, ?, ?)', [role.id, permission.id, scope]);
        if (Number(granted?.affectedRows) === 1) addedGrants.push(Number(permission.id));
    }
    await bumpStamp('permissions');
    getPermissionService().invalidate();

    return async () => {
        const current = await Database.getInstance();
        if (addedGrants.length > 0) {
            await current.query('DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN (?)', [role.id, addedGrants]);
        }
        if (createdPermissions.length > 0) {
            await current.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code IN (?))', [createdPermissions]);
            await current.query('DELETE FROM permissions WHERE code IN (?)', [createdPermissions]);
        }
        await bumpStamp('permissions');
        getPermissionService().invalidate();
    };
}

/** The code of the sample "Analyst" role the e2e tests use (a role below the admin with some module permissions). */
export const ANALYST_ROLE = 'd4218228-306b-4aba-a282-6702242c2107';

/**
 * Makes sure the sample "Analyst" role exists for a test run: level 50, not public, with the permissions of
 * the documents, the UDC lists and the webhooks. Tenshi 1.x seeded it from roles.json; since 2.0 nothing
 * seeds it, so the tests that need a role between the admin and the client create it. Returns the
 * cleanup: it removes the role only when this call created it (a database that already has it keeps it).
 */
export async function ensureAnalystRole(): Promise<() => Promise<void>> {
    const ds = await Database.getInstance();
    const [existing] = await ds.query('SELECT id FROM roles WHERE code = ?', [ANALYST_ROLE]);
    if (existing) return async () => undefined;

    await ds.query("INSERT INTO roles (code, name, description, level, system_key, is_public, is_default, is_org_assignable) VALUES (?, 'Analyst', 'Test role', 50, NULL, 0, 0, 0)", [ANALYST_ROLE]);
    const actions = ['create', 'update', 'delete', 'get_by_id', 'get_all'];
    const revoke = await grantForTest(ANALYST_ROLE, [...['document', 'unit_dynamic_central'].flatMap(module => actions.map(action => `${module}.${action}`)), 'webhook.manage']);
    return async () => {
        await revoke();
        const current = await Database.getInstance();
        await current.query('DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE code = ?)', [ANALYST_ROLE]);
        await current.query('DELETE FROM roles WHERE code = ?', [ANALYST_ROLE]);
        await bumpStamp('permissions');
        getPermissionService().invalidate();
    };
}
/** Registers the hooks of a test file that needs the sample "Analyst" role (call it inside the describe). */
export function useAnalystRole(): void {
    let cleanup: (() => Promise<void>) | null = null;
    beforeAll(async () => { cleanup = await ensureAnalystRole(); });
    afterAll(async () => { await cleanup?.(); });
}
/**
 * Remembers the admin role (level, is_org_assignable and every grant) so a test that changes it (the move to
 * multi-tenant gives it the shape of the administrator of an organization) can put it back exactly as it was.
 * Returns the restore function: call it in afterAll. Nothing is deleted from the database but the grants the test added.
 */
export async function snapshotAdminRole(): Promise<() => Promise<void>> {
    const ds = await Database.getInstance();
    const [role] = await ds.query("SELECT id, level, is_org_assignable FROM roles WHERE system_key = 'admin' AND is_deleted = 0 LIMIT 1");
    if (!role) return async () => undefined;
    const grants: Array<{ permission_id: number; scope: string }> = await ds.query(
        'SELECT permission_id, scope FROM role_permissions WHERE role_id = ?', [role.id]);
    return async () => {
        const current = await Database.getInstance();
        await current.query('UPDATE roles SET level = ?, is_org_assignable = ? WHERE id = ?', [role.level, role.is_org_assignable, role.id]);
        await current.query('DELETE FROM role_permissions WHERE role_id = ?', [role.id]);
        for (const grant of grants) {
            await current.query('INSERT IGNORE INTO role_permissions (role_id, permission_id, scope) VALUES (?, ?, ?)', [role.id, grant.permission_id, grant.scope]);
        }
        await bumpStamp('permissions');
        getPermissionService().invalidate();
    };
}
