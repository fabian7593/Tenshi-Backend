import { defineModule } from '@TenshiJS/modules/defineModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { CatalogEntry, ROLE_LEVELS, permissionAreaOf, permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { systemRoleLevel } from '@TenshiJS/rbac/PermissionService';
import { adminRoleProblems, applyAdminRole, ownerOnlyKeys } from '@TenshiJS/rbac/AdminRole';
import { moveMemberPermissions, plannedGrants } from '@TenshiJS/rbac/RbacSeeder';
import { permissionToResponse } from '@TenshiJS/builtin/role/dtos/RoleDTO';
import { loadAppModules } from '@TenshiJS/app/Composition';

/*
    The scope of the permissions (platform or organization) and the admin role of the multi-tenant mode, without a
    database: the default of a permission, the catalog of the modules, the levels by mode, the grants of a new
    database and the SQL of the change of the admin role.
*/

const entry = (key: string, scope: 'platform' | 'organization', grantTo: Array<'admin' | 'client' | 'owner'>): CatalogEntry =>
    ({ key, module: 'm', description: null, scoped: false, grantTo, scope });

/** A fake EntityManager that answers the queries by their first words and keeps them. */
function fakeManager(answer: (sql: string) => unknown) {
    const queries: string[] = [];
    const manager: any = { query: async (sql: string) => { queries.push(sql); return answer(sql); } };
    return { manager, queries };
}

describe('the permissions a role gets only for its own rows (grantOwn)', () => {
    const roles = [{ code: 'A', system_key: 'admin' as const }, { code: 'C', system_key: 'client' as const }, { code: 'O', system_key: 'owner' as const }];
    const habit: CatalogEntry = { ...entry('habit.update', 'organization', ['admin']), scoped: true, grantOwn: ['client'] };
    const grantsOf = (item: CatalogEntry, mode: 'single' | 'multi') => plannedGrants(roles, [item], new Set(['A', 'C', 'O']), new Set([item.key]), mode);

    it('the admin gets every row, the client its own; the owner what the client gets, unless the module gives it everything', () => {
        expect(grantsOf(habit, 'single')).toEqual([['A', 'habit.update', 'all'], ['C', 'habit.update', 'own'], ['O', 'habit.update', 'own']]);
        expect(grantsOf({ ...habit, grantTo: ['admin', 'owner'] }, 'multi')).toEqual([['A', 'habit.update', 'all'], ['C', 'habit.update', 'own'], ['O', 'habit.update', 'all']]);
        // In both lists: every row
        expect(grantsOf({ ...habit, grantTo: ['client'] }, 'single')).toEqual([['C', 'habit.update', 'all'], ['O', 'habit.update', 'all']]);
    });

    it('the catalog keeps it, and the catalog of a module without it does not change', () => {
        const catalog = permissionCatalog([
            { module: 'HABIT', actions: ['UPDATE'], grantTo: ['admin'], grantOwn: ['client'], declaredBy: 'habit' },
            { key: 'habit.export', grantTo: ['admin'], declaredBy: 'habit' },
        ]);
        expect(catalog.find(item => item.key === 'habit.update')).toMatchObject({ scoped: true, grantTo: ['admin'], grantOwn: ['client'] });
        expect(catalog.find(item => item.key === 'habit.export')).not.toHaveProperty('grantOwn');
    });

    it('defineModule refuses a role it does not know and a permission that cannot be given for the own rows', () => {
        const declare = (permission: object) => () => defineModule({ name: 'probe', version: '1', description: 'x', permissions: [permission as any] });
        expect(declare({ module: 'A', actions: ['GET_ALL'], grantOwn: ['super_admin'] })).toThrow(/grantOwn lists only/);
        expect(declare({ module: 'A', actions: ['GET_ALL'], grantOwn: 'client' })).toThrow(/grantOwn lists only/);
        expect(declare({ module: 'A', actions: ['GET_ALL'], grantOwn: ['client'], scoped: false })).toThrow(/must be scoped/);
        expect(declare({ key: 'a.read', grantOwn: ['client'] })).toThrow(/must be scoped/);
        expect(declare({ key: 'a.read', grantOwn: ['client'], scoped: true })).not.toThrow();
        expect(() => defineModule({ name: 'probe', version: '1', description: 'x', personalEntities: [undefined as any] })).toThrow(/personalEntities/);
    });
});

describe('the permissions the members of a company get for its rows (grantMembers)', () => {
    const roles = [{ code: 'A', system_key: 'admin' as const }, { code: 'C', system_key: 'client' as const }, { code: 'O', system_key: 'owner' as const }];
    const order: CatalogEntry = { ...entry('order.get_all', 'organization', ['admin', 'owner']), grantMembers: true };
    const grantsOf = (item: CatalogEntry, mode: 'single' | 'multi') => plannedGrants(roles, [item], new Set(['A', 'C', 'O']), new Set([item.key]), mode);

    it('with companies the client role gets it; without them it does not, because it would open the rows of everybody', () => {
        expect(grantsOf(order, 'multi')).toEqual([['A', order.key, 'all'], ['C', order.key, 'all'], ['O', order.key, 'all']]);
        expect(grantsOf(order, 'single')).toEqual([['A', order.key, 'all'], ['O', order.key, 'all']]);
        // Never for a permission of the platform, whatever its module says
        expect(grantsOf({ ...order, scope: 'platform' }, 'multi').map(([role]) => role)).not.toContain('C');
    });

    it('the catalog keeps it only when it is true, with the scope the module gives it', () => {
        const catalog = permissionCatalog([
            { module: 'ORDER', actions: ['GET_ALL'], scope: 'organization', grantTo: ['admin', 'owner'], grantMembers: true, declaredBy: 'shop' },
            { module: 'ORDER', actions: ['DELETE'], scope: 'organization', grantTo: ['admin', 'owner'], grantMembers: false, declaredBy: 'shop' },
        ]);
        expect(catalog.find(item => item.key === 'order.get_all')).toMatchObject({ grantMembers: true, scope: 'organization' });
        expect(catalog.find(item => item.key === 'order.delete')).not.toHaveProperty('grantMembers');
    });

    it('defineModule refuses it where there is no company', () => {
        const declare = (permission: object, more: object = {}) => () => defineModule({ name: 'probe', version: '1', description: 'x', permissions: [permission as any], ...more });
        expect(declare({ module: 'A', actions: ['GET_ALL'], grantMembers: true })).toThrow(/grantMembers/);
        expect(declare({ module: 'A', actions: ['GET_ALL'], grantMembers: 'yes', scope: 'organization' })).toThrow(/grantMembers/);
        expect(declare({ module: 'A', actions: ['GET_ALL'], grantMembers: true, scope: 'organization' })).not.toThrow();
    });

    it('moving the data to companies gives it to the client role, and moving it back takes it, without touching the rest', async () => {
        const catalog = [order, entry('order.delete', 'organization', ['admin', 'owner']), { ...entry('order.see', 'organization', ['client']), grantMembers: true }];
        const multi = fakeManager(() => ({ affectedRows: 1 }));
        expect(await moveMemberPermissions(multi.manager, 'multi', catalog)).toBe(1);
        expect(multi.queries).toHaveLength(1);
        expect(multi.queries[0]).toMatch(/^INSERT IGNORE INTO role_permissions .*r\.system_key = 'client'/);
        const single = fakeManager(sql => (sql.startsWith('SELECT') ? [{ role_id: 3, permission_id: 8 }, { role_id: 3, permission_id: 9 }] : { affectedRows: 2 }));
        expect(await moveMemberPermissions(single.manager, 'single', catalog)).toBe(2);
        expect(single.queries.map(sql => sql.slice(0, 6))).toEqual(['SELECT', 'DELETE']);
        // Nothing declared, nothing asked
        const none = fakeManager(() => []);
        expect(await moveMemberPermissions(none.manager, 'single', [entry('order.delete', 'organization', ['admin'])])).toBe(0);
        expect(none.queries).toEqual([]);
    });
});

describe('the scope of a permission', () => {
    it('says what it says; else organization when its module has tenant entities; else platform', () => {
        expect(permissionAreaOf({ scope: 'platform', tenant: true })).toBe('platform');
        expect(permissionAreaOf({ scope: 'organization', tenant: false })).toBe('organization');
        expect(permissionAreaOf({ tenant: true })).toBe('organization');
        expect(permissionAreaOf({ tenant: false })).toBe('platform');
        expect(permissionAreaOf({})).toBe('platform');
    });

    it('the catalog of a module with tenant entities defaults to organization, and every action of a declaration shares its scope', () => {
        const catalog = permissionCatalog([
            { module: 'ORDER', actions: ['CREATE', 'GET_ALL'], declaredBy: 'orders', tenant: true },
            { module: 'PLAN', actions: ['CREATE'], declaredBy: 'orders', tenant: true, scope: 'platform' },
            { key: 'report.sales', declaredBy: 'reports', tenant: false },
            { key: 'role.get_all', declaredBy: 'roles', scope: 'organization' },
        ]);
        expect(Object.fromEntries(catalog.map(item => [item.key, item.scope]))).toEqual({
            'order.create': 'organization', 'order.get_all': 'organization', 'plan.create': 'platform',
            'report.sales': 'platform', 'role.get_all': 'organization',
        });
    });

    it('a module refuses a scope that is not platform or organization', () => {
        expect(() => defineModule({ name: 'scope_test', version: '1.0.0', description: 'x', permissions: [{ key: 'scope_test.read', scope: 'everywhere' as any }] }))
            .toThrow(/platform.*organization/);
        expect(() => defineModule({ name: 'scope_ok', version: '1.0.0', description: 'x', permissions: [{ key: 'scope_ok.read', scope: 'organization' }] })).not.toThrow();
    });

    it('the built-in modules: what reaches the platform is platform, what an organization does is organization', () => {
        loadAppModules();
        const scopes = new Map(permissionCatalog(moduleRegistry.permissions()).map(item => [item.key, item.scope]));
        for (const key of ['user.get_all', 'audit.get_all', 'role.manage', 'role.assign', 'organization.get_all', 'plan.create', 'plan.get_all', 'coupon.create',
                           'subscription.create', 'subscription.update', 'subscription.get_all', 'credits.adjust', 'credits.read', 'credit_pack.create', 'credit_action_price.update', 'credit_action_price.get_all','cache.clear', 'job.get_all', 'embeddings.reindex', 'ui.audit', 'session.revoke']) {
            expect([key, scopes.get(key)]).toEqual([key, 'platform']);
        }
        for (const key of ['organization.update', 'organization.close', 'organization.transfer', 'organization.invite', 'organization.member_manage', 'organization.member_read',
                           'organization.billing', 'ui.organizations', 'role.get_all', 'upload.create', 'rag.get_all', 'ai.create', 'webhook.manage']) {
            expect([key, scopes.get(key)]).toEqual([key, 'organization']);
        }
        // Every permission of the catalog has one
        expect([...scopes.values()].every(scope => scope === 'platform' || scope === 'organization')).toBe(true);
    });

    it('GET /permissions says it', () => {
        expect(permissionToResponse({ key: 'a.b', module: 'm', description: null, scoped: true, scope: 'organization' })).toEqual(expect.objectContaining({ scope: 'organization' }));
    });
});

describe('the admin role by mode', () => {
    it('the levels: 80 in single mode, 60 in multi-tenant mode (below the owner, 70)', () => {
        expect(systemRoleLevel('admin', 'single')).toBe(80);
        expect(systemRoleLevel('admin', 'multi')).toBe(ROLE_LEVELS.ORGANIZATION_ADMIN);
        expect(ROLE_LEVELS.ORGANIZATION_ADMIN).toBeLessThan(ROLE_LEVELS.ORGANIZATION_OWNER);
        expect(systemRoleLevel('owner', 'multi')).toBe(70);
        expect(systemRoleLevel('super_admin', 'multi')).toBe(100);
        expect(systemRoleLevel('client', 'multi')).toBe(10);
    });

    const catalog: CatalogEntry[] = [
        entry('user.get_all', 'platform', ['admin']),
        entry('organization.update', 'organization', ['admin', 'owner']),
        entry('organization.close', 'organization', ['owner']),
        entry('document.get_all', 'platform', ['admin', 'client']),
        entry('role.manage', 'platform', []),
    ];

    it('a new database in multi mode gives the admin only the organization permissions it is meant to have', () => {
        const roles = [{ code: 'admin', system_key: 'admin' as const }, { code: 'org_owner', system_key: 'owner' as const }];
        const all = new Set(roles.map(role => role.code));
        const keys = new Set(catalog.map(item => item.key));
        const grants = (mode: 'single' | 'multi') => plannedGrants(roles, catalog, all, keys, mode).filter(([role]) => role === 'admin').map(([, key]) => key);
        expect(grants('single')).toEqual(['user.get_all', 'organization.update', 'document.get_all']);
        expect(grants('multi')).toEqual(['organization.update']);
        expect(plannedGrants(roles, catalog, all, keys, 'multi').filter(([role]) => role === 'org_owner').map(([, key]) => key))
            .toEqual(['organization.update', 'organization.close', 'document.get_all']);
    });

    it('the permissions only an owner has', () => {
        expect(ownerOnlyKeys(catalog)).toEqual(['organization.close']);
    });

    it('multi: the level and the mark are set, the platform grants and the owner-only ones are taken away, the client and the owner are re-held', async () => {
        const { manager, queries } = fakeManager(sql => (/^(UPDATE|DELETE|INSERT)/.test(sql) ? { affectedRows: 2 } : [{ role_id: 1, permission_id: 5 }, { role_id: 1, permission_id: 6 }]));
        const result = await applyAdminRole(manager, 'multi', catalog);
        expect(result).toEqual({ mode: 'multi', roleChanged: true, grantsRemoved: 4, grantsAdded: 8 });
        expect(queries[0]).toMatch(/UPDATE roles SET level = \?, is_org_assignable = 1 WHERE system_key = 'admin'/);
        expect(queries.filter(sql => sql.startsWith('DELETE'))).toHaveLength(2);
        // MySQL (error 1093) and MariaDB both run it: a DELETE never reads its own table, it deletes by the ids it selected first
        expect(queries.filter(sql => sql.startsWith('DELETE')).every(sql => !/JOIN|SELECT/i.test(sql))).toBe(true);
        expect(queries.some(sql => sql.startsWith('SELECT rp.role_id') && /p\.scope = 'platform'/.test(sql))).toBe(true);
        expect(queries.some(sql => /p\.code IN \(\?\)/.test(sql))).toBe(true);
        // The client role is held by the admin and the owner, then the admin role by the owner (insert + widen each)
        expect(queries.filter(sql => sql.startsWith('INSERT IGNORE INTO role_permissions'))).toHaveLength(2);
        expect(queries.filter(sql => sql.startsWith('UPDATE role_permissions'))).toHaveLength(2);
    });

    it('multi without an owner-only permission in the catalog does not run the second delete; nothing changed = nothing to say', async () => {
        const { manager, queries } = fakeManager(sql => (sql.startsWith('SELECT rp.role_id') ? [] : { affectedRows: 0 }));
        const result = await applyAdminRole(manager, 'multi', catalog.filter(item => item.key !== 'organization.close'));
        expect(result).toEqual({ mode: 'multi', roleChanged: false, grantsRemoved: 0, grantsAdded: 0 });
        expect(queries.filter(sql => sql.startsWith('DELETE'))).toHaveLength(0);
    });

    it('multi: the grants to remove are deleted by their ids, per role and in batches of 200', async () => {
        const rows = Array.from({ length: 450 }, (_, index) => ({ role_id: 1, permission_id: index + 1 })).concat([{ role_id: 2, permission_id: 9 }]);
        const deletes: Array<{ sql: string; params: any[] }> = [];
        const manager: any = {
            query: async (sql: string, params: any[] = []) => {
                if (sql.startsWith('DELETE')) { deletes.push({ sql, params }); return { affectedRows: params[1].length }; }
                return sql.startsWith('SELECT rp.role_id') && sql.includes("p.scope = 'platform'") ? rows : /^(UPDATE|INSERT)/.test(sql) ? { affectedRows: 0 } : [];
            },
        };
        const result = await applyAdminRole(manager, 'multi', [entry('organization.close', 'organization', ['owner'])]);
        expect(result.grantsRemoved).toBe(451);
        expect(deletes.map(item => [item.params[0], item.params[1].length])).toEqual([[1, 200], [1, 200], [1, 50], [2, 1]]);
        expect(deletes.every(item => item.sql === 'DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN (?)')).toBe(true);
    });

    it('single: the level goes back to 80 and the permissions the modules give the admin come back', async () => {
        const { manager, queries } = fakeManager(() => ({ affectedRows: 3 }));
        const result = await applyAdminRole(manager, 'single', catalog);
        expect(result).toEqual({ mode: 'single', roleChanged: true, grantsRemoved: 0, grantsAdded: 3 });
        expect(queries[0]).toMatch(/is_org_assignable = 0/);
        expect(queries[1]).toMatch(/INSERT IGNORE INTO role_permissions/);
    });

    it('the problems of an admin role that still has the shape of single mode', async () => {
        const sqlOf = (level: number, platform: number) => fakeManager(sql => (/FROM roles WHERE system_key = 'admin'/.test(sql) ? [{ level, is_org_assignable: 0 }] : [{ total: platform }]));
        expect(await adminRoleProblems(sqlOf(80, 0).manager, 'single')).toEqual([]);
        expect(await adminRoleProblems(sqlOf(60, 0).manager, 'multi')).toEqual([]);
        const problems = await adminRoleProblems(sqlOf(80, 5).manager, 'multi');
        expect(problems).toEqual([expect.stringContaining('level 80'), expect.stringContaining('5 permission(s) that reach the whole platform')]);
        // No admin role in the database: nothing to say
        expect(await adminRoleProblems(fakeManager(() => []).manager, 'multi')).toEqual([]);
    });
});
