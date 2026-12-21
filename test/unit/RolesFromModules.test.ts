import ConfigManager from '@TenshiJS/config/ConfigManager';
import { APP_MODULES } from '@index/appModules';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { permissionCatalog } from '@TenshiJS/rbac/PermissionCatalog';
import { desiredRoles, plannedGrants } from '@TenshiJS/rbac/RbacSeeder';

/*
    The roles.json of 1.x is gone, so a new database is seeded only from the system roles and
    from what every module declares in defineModule (permissions + grantTo). These are the roles and
    permissions the seed with roles.json left (the data below was read from a database seeded that
    way), so the same ones must come out of the declarations.

    On purpose they are NOT seeded any more: the sample role "Analyst" and the sample permissions of
    the roles.json that came with the repository (the module TEST, and the screens ui.products and
    ui.create_new_project): they belonged to an example application, not to a module.
*/

const config = ConfigManager.getInstance().getConfig();
const SUPER = config.SERVER.SUPER_ADMIN_ROLE as string;

/** What the client role (CUSTOMER in the development config) was given by the seed with roles.json. */
const CLIENT_GRANTS_WITH_ROLES_JSON = [
    // F1 adds ai.update: a client continues, closes or cancels its own runs of agents (3.1.7: and renames its chats; ai.delete deletes them)
    'ai.create', 'ai.delete', 'ai.get_all', 'ai.get_by_id', 'ai.update',
    // Phase 4 adds ai.memory: a client sees, changes and deletes what the AI remembers about it (off until it turns it on)
    'ai.memory',
    'document.create', 'document.delete', 'document.get_all', 'document.get_by_id',
    // F2c adds mcp.connect: a client connects its MCP client (its tools are the ones its role allows)
    'mcp.connect',
    'organization.create',
    // F2a adds the RAG: a client ingests its documents, searches them and asks questions
    'rag.create', 'rag.delete', 'rag.get_all', 'rag.get_by_id',
    // 3.1.25 and 3.1.26 add the reports and the schedules: a client asks about its own data and schedules what it may open
    'report.use', 'schedule.use',
    'semantic_note.create', 'semantic_note.get_all',
    'ui.organizations',
    'upload.create', 'upload.delete', 'upload.get_all', 'upload.get_by_id', 'upload.update',
    'user_notification.delete', 'user_notification.get_all', 'user_notification.get_by_id', 'user_notification.update',
];
/** The permissions of the sample roles.json that no module declares. */
const SAMPLE_ONLY = ['ui.products', 'ui.create_new_project', 'test.create', 'test.delete', 'test.get_all', 'test.get_by_id', 'test.update'];

function seedFromModules(mode: 'single' | 'multi' = 'single') {
    const catalog = permissionCatalog(moduleRegistry.permissions());
    const roles = desiredRoles({ ...config, TENANCY: { ...config.TENANCY, MODE: mode } })
        .map(role => ({ code: role.code, system_key: role.systemKey }));
    const grants = plannedGrants(roles, catalog, new Set(roles.map(role => role.code)), new Set(catalog.map(entry => entry.key)), mode);
    const of = (code: string) => grants.filter(([role]) => role === code).map(([, key]) => key).sort();
    return { catalog, roles, of };
}

describe('A new database gets its roles and permissions from the modules (no roles.json)', () => {
    beforeAll(() => { expect(APP_MODULES.length).toBeGreaterThan(0); });

    it('the system roles are the ones roles.json named: the super admin, the admin and the client', () => {
        const { roles } = seedFromModules();
        expect(roles).toEqual([
            { code: SUPER, system_key: 'super_admin' },
            { code: config.ROLES.ADMIN_ROLE, system_key: 'admin' },
            { code: config.ROLES.CLIENT_ROLE, system_key: 'client' },
        ]);
    });

    it('the client role gets exactly the permissions roles.json gave it (the sample screen aside)', () => {
        const { of } = seedFromModules();
        expect(of(config.ROLES.CLIENT_ROLE)).toEqual([...CLIENT_GRANTS_WITH_ROLES_JSON].sort());
    });

    it('the admin role gets every permission of the modules except role.manage and the ones only an owner has (the grants of the client are added at the start by holdClientPermissions)', () => {
        const { catalog, of } = seedFromModules();
        // Only the owner of an organization closes it or hands it over; role.manage, suspending a company and entering it as support
        // are the super admin's (the platform console)
        const onlyOthers = ['role.manage', 'organization.close', 'organization.transfer', 'organization.role_manage', 'organization.suspend', 'organization.support_access', 'organization.client_transfer'];
        const everything = catalog.map(entry => entry.key).filter(key => !onlyOthers.includes(key)).sort();
        expect(of(config.ROLES.ADMIN_ROLE)).toEqual(everything);
        expect(everything).toEqual(expect.arrayContaining(['user.update', 'payment.update', 'audit.get_all', 'role.get_all', 'role.assign', 'session.revoke', 'ui.audit']));
        // The clients' functions are a subset of the admin's: nothing needs to be added for the admin to give the client role
        expect(CLIENT_GRANTS_WITH_ROLES_JSON.every(key => everything.includes(key))).toBe(true);
    });

    it('the super admin has no rows (every permission, always) and the sample permissions are not in the catalog', () => {
        const { catalog, of } = seedFromModules();
        expect(of(SUPER)).toEqual([]);
        const keys = new Set(catalog.map(entry => entry.key));
        expect(SAMPLE_ONLY.filter(key => keys.has(key))).toEqual([]);
    });

    it('in multi-tenant mode the admin gets only permissions of the organization scope, and the owner what it needs to give the admin role', () => {
        const { catalog, of } = seedFromModules('multi');
        const scopeOf = new Map(catalog.map(entry => [entry.key, entry.scope]));
        const admin = of(config.ROLES.ADMIN_ROLE);
        expect(admin.length).toBeGreaterThan(10);
        expect(admin.filter(key => scopeOf.get(key) !== 'organization')).toEqual([]);
        expect(admin).toEqual(expect.arrayContaining(['organization.update', 'organization.invite', 'organization.member_manage', 'organization.member_read', 'ui.organizations', 'role.get_all']));
        // Nothing that reaches the whole platform, and nothing only an owner has
        expect(admin).not.toEqual(expect.arrayContaining(['user.get_all']));
        // Gifting or extending a plan is the platform's: the admin of a company never gets subscription.*
        expect(admin.filter(key => key.startsWith('subscription.'))).toEqual([]);
        expect(of(config.TENANCY.OWNER_ROLE).filter(key => key.startsWith('subscription.'))).toEqual([]);
        for (const key of ['user.get_all', 'audit.get_all', 'organization.get_all', 'plan.create', 'credits.adjust', 'role.manage', 'role.assign', 'organization.close', 'organization.transfer', 'organization.role_manage']) {
            expect(admin).not.toContain(key);
        }
        // The owner holds everything the admin has (it gives the role) and what only it has
        const owner = of(config.TENANCY.OWNER_ROLE);
        expect(owner).toEqual(expect.arrayContaining(['organization.close', 'organization.transfer', 'organization.role_manage']));
    });

    it('in multi-tenant mode the owner gets what the client gets, plus what the modules declare for it', () => {
        const { of } = seedFromModules('multi');
        const owner = of(config.TENANCY.OWNER_ROLE);
        expect(owner).toEqual(expect.arrayContaining(CLIENT_GRANTS_WITH_ROLES_JSON));
        expect(owner).toEqual(expect.arrayContaining(['organization.update', 'organization.close', 'organization.invite', 'organization.member_manage']));
        expect(owner).not.toContain('role.manage');
    });

    it('nothing is granted for a role or a permission that already existed', () => {
        const { catalog, roles } = seedFromModules();
        expect(plannedGrants(roles, catalog, new Set(), new Set())).toEqual([]);
        // A permission created now goes only to the roles that the module names for it
        expect(plannedGrants(roles, catalog, new Set(), new Set(['document.get_all'])).map(([role]) => role).sort())
            .toEqual([config.ROLES.ADMIN_ROLE, config.ROLES.CLIENT_ROLE].sort());
    });
});
