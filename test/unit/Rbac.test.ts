import jsonwebtoken from 'jsonwebtoken';
import ConfigManager, { normalizeRolesConfig, normalizeSessionsConfig } from '@TenshiJS/config/ConfigManager';
import GenericController from '@TenshiJS/generics/Controller/GenericController';
import ActionController from '@TenshiJS/generics/Controller/ActionController';
import RequestHandlerBuilder from '@TenshiJS/generics/RequestHandler/RequestHandlerBuilder';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import JWTService from '@TenshiJS/helpers/JWT';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import {
    ROLE_LEVELS, isPermissionKey, isUiKey, legacyPermissionKey, permissionCatalog, screenNameOf,
} from '@TenshiJS/rbac/PermissionCatalog';
import { PermissionService, getPermissionService, systemKeyOfCode, systemRoleLevel } from '@TenshiJS/rbac/PermissionService';
import {
    RoleActor, RoleRuleError, actorOf, assertCanAssignRole, assertCanGrant, assertCanManageLevel, assertHoldsPermissionsOf, assertKeepsAnActiveSuperAdmin, assertOpensThePlatform,
    canGiveOnPlatform, canManageLevel,
} from '@TenshiJS/rbac/RoleGuard';
import { desiredRoles } from '@TenshiJS/rbac/RbacSeeder';
import { requirePermission, permissionScopeOf } from '@TenshiJS/middlewares/RequirePermission';
import { isMandatoryAuditAction, isSecurityAction } from '@TenshiJS/audit/SecurityEvents';
import * as AuditRecorder from '@TenshiJS/audit/AuditRecorder';
import { genericAuditEntry, registerAuditSubscribers } from '@TenshiJS/audit/AuditSubscribers';
import { securityRetentionDays } from '@TenshiJS/audit/AuditRetention';
import { EventBus } from '@TenshiJS/events/EventBus';
import { clearStampsForTests, refreshStamps, stampOf, stampsAgeMs } from '@TenshiJS/cache/VersionStamps';
import { touchSessionActivity } from '@TenshiJS/security/SessionActivity';
import { clearTokenCacheForTests, isAccessTokenRevoked, markSessionsEnded } from '@TenshiJS/utils/nodeCacheUtils';
import { registerConfigReactions } from '@TenshiJS/config/ConfigReactions';
import { parsePermissionGrants, parseRoleAssignment, parseRoleInput } from '@TenshiJS/builtin/role/validations/RoleValidations';
import { myPermissionsToResponse, permissionToResponse, roleToResponse } from '@TenshiJS/builtin/role/dtos/RoleDTO';
import { answerRuleError } from '@TenshiJS/errors/answerRuleError';
import { ROLE_RULES } from '@TenshiJS/builtin/role/utils/RoleErrorRules';
import { isSessionActive, loginReportToResponse, sessionToResponse } from '@TenshiJS/builtin/auth/dtos/UserSessionDTO';
import { loginReportFilters } from '@TenshiJS/builtin/auth/validations/SessionValidations';
import { deviceOf } from '@TenshiJS/builtin/auth/services/UserSessionService';
import { FakeRepository, PlainAdapter } from '../support/FakeRepository';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { fakeRequest, fakeResponse, withLocals, signAccessToken } from '../support/http';
import { CUSTOM_LEVEL, restoreRoles, useRoles } from '../support/fakeRoles';

/*
    without a database: the names of the permissions, the roles of the permission service
    (a test double, see test/support/fakeRoles.ts), the rules of the levels, requirePermission, the scope "own", the bodies of
    the role routes, the mandatory audit and the helpers of the sessions.
*/

const config = ConfigManager.getInstance().getConfig();
const SUPER = config.SERVER.SUPER_ADMIN_ROLE as string;
const FAKE_ROLES = [
    { id: 1, code: SUPER, name: 'Administrator', description: 'all', is_public: false, modules: [{ name: 'DOCUMENT', function_list: ['GET_ALL'] }], screens: [{ name: 'PRODUCTS', function_list: [] }] },
    { id: 2, code: 'ANALYST', name: 'Analyst', description: 'reports', is_public: false, modules: [{ name: 'DOCUMENT', function_list: ['GET_ALL', 'CREATE'] }, { name: 'BAD NAME', function_list: ['X'] }], screens: [] },
    { id: 3, code: 'CUSTOMER', name: 'Customer', description: 'public', is_public: true, modules: [{ name: 'SAMPLE_ITEM', function_list: ['GET_ALL', 'GET_BY_ID', 'CREATE'] }, { name: 'NONE', function_list: null }], screens: [{ name: 'PRODUCTS', function_list: [] }] },
];

const actor = (level: number, isSuperAdmin = false, userId = 'actor-1', roleCode = 'R'): RoleActor => ({ userId, roleCode, level, isSuperAdmin });

beforeAll(() => {
    useRoles(FAKE_ROLES);
});

afterAll(() => {
    restoreRoles();
    jest.restoreAllMocks();
});

describe('The names of the permissions and the catalog', () => {
    it('legacy keys, screens, ui keys and the validation of a key', () => {
        expect(legacyPermissionKey('UNIT_DYNAMIC_CENTRAL', 'GET_ALL')).toBe('unit_dynamic_central.get_all');
        expect(legacyPermissionKey(undefined as any, undefined as any)).toBe('.');
        expect(isUiKey('ui.products')).toBe(true);
        expect(isUiKey('payment.update')).toBe(false);
        expect(screenNameOf('ui.products')).toBe('PRODUCTS');
        expect(isPermissionKey('payment.update')).toBe(true);
        expect(isPermissionKey('Payment.Update')).toBe(false);
        expect(isPermissionKey('nodot')).toBe(false);
        expect(isPermissionKey(42)).toBe(false);
    });

    it('builds the catalog of the modules (module + actions, or a key), sorted and without repeats', () => {
        const catalog = permissionCatalog([
            { module: 'PAYMENT', actions: ['UPDATE'], description: 'Payments', declaredBy: 'payments' },
            { module: 'JOB', actions: ['GET_ALL'], scoped: false, grantTo: ['client'], declaredBy: 'queue' },
            { key: 'role.manage', description: 'Roles', grantTo: [], declaredBy: 'roles' },
            { key: 'ui.audit', declaredBy: 'audit' },
            { key: 'payment.update', description: 'a repeat is ignored', declaredBy: 'other' },
        ]);
        const byKey = new Map(catalog.map(entry => [entry.key, entry]));
        expect(catalog.map(entry => entry.key)).toEqual([...catalog.map(entry => entry.key)].sort());
        expect(byKey.get('payment.update')).toEqual({ key: 'payment.update', module: 'payments', description: 'Payments (update)', scoped: true, grantTo: ['admin'], scope: 'platform', texts: null });
        expect(byKey.get('job.get_all')).toEqual(expect.objectContaining({ description: null, scoped: false, grantTo: ['client'] }));
        expect(byKey.get('role.manage')).toEqual(expect.objectContaining({ module: 'roles', scoped: false, grantTo: [] }));
        expect(byKey.get('ui.audit')?.grantTo).toEqual(['admin']);
        expect(permissionCatalog([])).toEqual([]);
    });

    it('defineModule checks the permissions: module + actions or a key, and grantTo only admin or client', () => {
        const base = { name: 'perm-probe', version: '1.0.0', description: 'x' };
        expect(defineModule({ ...base, permissions: [{ module: 'A', actions: ['GET_ALL'] }, { key: 'probe.read', grantTo: ['admin', 'client'] }] })).toBeTruthy();
        expect(() => defineModule({ ...base, permissions: [{ key: 'Not A Key' }] })).toThrow(/lowercase words split by dots/);
        expect(() => defineModule({ ...base, permissions: [{ description: 'nothing' }] })).toThrow(/a module and a list of actions/);
        expect(() => defineModule({ ...base, permissions: [{ key: 'probe.read', grantTo: ['super_admin' as any] }] })).toThrow(/grantTo/);
        expect(() => defineModule({ ...base, permissions: [{ key: 'probe.read', grantTo: 'admin' as any }] })).toThrow(/grantTo/);
    });

    it('the configuration of ROLES and SESSIONS has safe defaults', () => {
        expect(normalizeRolesConfig(undefined)).toEqual({ ADMIN_ROLE: 'admin', CLIENT_ROLE: 'client', CACHE_CHECK_SECONDS: 1 });
        expect(normalizeRolesConfig({ ADMIN_ROLE: '  boss ', CLIENT_ROLE: '', CACHE_CHECK_SECONDS: 0 }))
            .toEqual({ ADMIN_ROLE: 'boss', CLIENT_ROLE: 'client', CACHE_CHECK_SECONDS: 0 });
        expect(normalizeRolesConfig({ SOURCE: 'file', ADMIN_ROLE: 7 })).toEqual({ ADMIN_ROLE: 'admin', CLIENT_ROLE: 'client', CACHE_CHECK_SECONDS: 1 });
        expect(normalizeSessionsConfig(undefined)).toEqual({ RETENTION_DAYS: 180, ACTIVITY_WRITE_SECONDS: 300 });
        expect(normalizeSessionsConfig({ RETENTION_DAYS: 0, ACTIVITY_WRITE_SECONDS: 60 })).toEqual({ RETENTION_DAYS: 0, ACTIVITY_WRITE_SECONDS: 60 });
        expect(config.SESSIONS.ACTIVITY_WRITE_SECONDS).toBeGreaterThan(0);
    });
});

describe('The permissions of the roles (test double of the roles)', () => {
    beforeEach(() => { useRoles(FAKE_ROLES); });

    it('the super admin has every permission; the other roles only theirs', async () => {
        const service = getPermissionService();
        expect(await service.check(SUPER, 'anything.at_all')).toEqual({ allowed: true, scope: 'all' });
        expect(await service.check('CUSTOMER', 'sample_item.create')).toEqual({ allowed: true, scope: 'all' });
        expect(await service.check('CUSTOMER', 'sample_item.delete')).toEqual({ allowed: false, scope: null });
        expect(await service.check('NOBODY', 'sample_item.create')).toEqual({ allowed: false, scope: null });
        expect(await service.check('', 'sample_item.create')).toEqual({ allowed: false, scope: null });
        expect(await service.check(null, 'sample_item.create')).toEqual({ allowed: false, scope: null });
        expect(await service.isSuperAdmin(undefined)).toBe(false);
    });

    it('levels, system roles, the default role, the screens and the catalog', async () => {
        const service = getPermissionService();
        expect(await service.levelOf(SUPER)).toBe(ROLE_LEVELS.SUPER_ADMIN);
        expect(await service.levelOf('CUSTOMER')).toBe(ROLE_LEVELS.CLIENT);
        expect(await service.levelOf('ANALYST')).toBe(CUSTOM_LEVEL);
        expect(await service.levelOf('NOBODY')).toBe(0);
        expect(await service.roleOf('')).toBeNull();
        expect(await service.roleOf(undefined)).toBeNull();
        expect((await service.roleOf('CUSTOMER'))).toEqual(expect.objectContaining({ systemKey: 'client', isPublic: true, isDefault: true }));
        expect((await service.defaultRole())?.code).toBe('CUSTOMER');
        expect((await service.roles()).map(role => role.code)).toEqual([SUPER, 'ANALYST', 'CUSTOMER']);
        expect(await service.screensOf('CUSTOMER')).toEqual(['PRODUCTS']);
        expect((await service.permissionsOf('CUSTOMER')).map(p => p.key)).toEqual(['sample_item.create', 'sample_item.get_all', 'sample_item.get_by_id', 'ui.products']);
        expect(await service.permissionsOf('NOBODY')).toEqual([]);
        expect(await service.permissionsOf(undefined)).toEqual([]);
        const all = await service.permissionsOf(SUPER);
        expect(all.length).toBe((await service.catalog()).length);
        expect(all.every(permission => permission.scope === 'all')).toBe(true);
        expect(service.rolesOf({ role: 'CUSTOMER' })).toEqual(['CUSTOMER']);
        expect(service.rolesOf(null)).toEqual([]);
        expect(systemKeyOfCode(config.ROLES.ADMIN_ROLE)).toBe('admin');
        expect(systemKeyOfCode('ANALYST')).toBeNull();
        expect(systemRoleLevel(null)).toBeNull();
    });

    it('follows a new list of roles and has no default role without a client role', async () => {
        const service = getPermissionService();
        expect(await service.check('ANALYST', 'document.create')).toEqual({ allowed: true, scope: 'all' });
        useRoles([{ code: 'ANALYST', name: undefined, is_public: false, modules: [], screens: [] }]);
        expect(await service.check('ANALYST', 'document.create')).toEqual({ allowed: false, scope: null });
        expect((await service.roleOf('ANALYST'))?.name).toBe('ANALYST');
        expect(await service.defaultRole()).toBeNull();
    });

    it('the actor of a JWT: its level and whether it is the super admin', async () => {
        expect(await actorOf({ id: 7, role: SUPER })).toEqual({ userId: '7', roleCode: SUPER, level: 100, isSuperAdmin: true, organizationId: null });
        expect(await actorOf({ id: 'u', role: 'ANALYST' })).toEqual({ userId: 'u', roleCode: 'ANALYST', level: 50, isSuperAdmin: false, organizationId: null });
        expect((await actorOf({ id: 'u' })).level).toBe(0);
    });
});

describe('The rules of the levels (RoleGuard)', () => {
    const role = (level: number, systemKey: any = null) => ({ id: 1, code: 'X', name: 'X', description: null, level, systemKey, isPublic: false, isDefault: false, permissions: new Map() });

    it('nobody manages its own level or higher, except the super admin', () => {
        expect(canManageLevel(actor(80), 50)).toBe(true);
        expect(canManageLevel(actor(80), 80)).toBe(false);
        expect(canManageLevel(actor(100, true), 100)).toBe(true);
        expect(() => assertCanManageLevel(actor(80), 90)).toThrow(/roles of a level lower/);
        expect(() => assertCanManageLevel(actor(80), 90, 'user')).toThrow(/users whose role/);
        expect(() => assertCanManageLevel(actor(80), 10)).not.toThrow();
    });

    it('a role is given only below the own level, never to oneself, and only the super admin gives super_admin', () => {
        expect(() => assertCanAssignRole(actor(80), 'actor-1', 10, role(10))).toThrow(expect.objectContaining({ code: 'self_change' }));
        expect(() => assertCanAssignRole(actor(80), 'other', 80, role(10))).toThrow(expect.objectContaining({ code: 'forbidden_level' }));
        expect(() => assertCanAssignRole(actor(80), 'other', 10, role(80))).toThrow(/roles of a level lower/);
        expect(() => assertCanAssignRole(actor(80), 'other', 10, role(100, 'super_admin'))).toThrow(expect.objectContaining({ code: 'forbidden_level' }));
        expect(() => assertCanAssignRole(actor(80), 'other', 10, role(50))).not.toThrow();
        expect(() => assertCanAssignRole(actor(100, true), 'other', 100, role(100, 'super_admin'))).not.toThrow();
    });

    it('nobody gives a permission it does not have, nor a wider scope (anti-escalation)', () => {
        const catalog = [
            { key: 'doc.read', module: 'd', description: null, scoped: true },
            { key: 'ui.home', module: 'd', description: null, scoped: false },
        ];
        const held = new Map<string, 'own' | 'all'>([['doc.read', 'own'], ['ui.home', 'all']]);
        expect(() => assertCanGrant(actor(50), held, [{ key: 'nope.x', scope: 'all' }], catalog)).toThrow(expect.objectContaining({ code: 'unknown_permission' }));
        expect(() => assertCanGrant(actor(50), held, [{ key: 'ui.home', scope: 'own' }], catalog)).toThrow(expect.objectContaining({ code: 'scope_not_supported' }));
        expect(() => assertCanGrant(actor(50), new Map(), [{ key: 'doc.read', scope: 'own' }], catalog)).toThrow(expect.objectContaining({ code: 'permission_not_held' }));
        expect(() => assertCanGrant(actor(50), held, [{ key: 'doc.read', scope: 'all' }], catalog)).toThrow(expect.objectContaining({ code: 'scope_not_held' }));
        expect(() => assertCanGrant(actor(50), held, [{ key: 'doc.read', scope: 'own' }, { key: 'ui.home', scope: 'all' }], catalog)).not.toThrow();
        expect(() => assertCanGrant(actor(100, true), new Map(), [{ key: 'doc.read', scope: 'all' }], catalog)).not.toThrow();
    });

    it('the last active super admin is kept (the rows of the super admins are locked)', async () => {
        const queries: string[] = [];
        const managerWith = (ids: string[]) => ({ query: async (sql: string) => { queries.push(sql); return ids.map(id => ({ id })); } }) as any;
        // Stays a super admin: nothing to check
        await assertKeepsAnActiveSuperAdmin(managerWith([]), 'a', { roleCode: SUPER });
        await assertKeepsAnActiveSuperAdmin(managerWith([]), 'a', {});
        expect(queries).toHaveLength(0);
        // Not an active super admin, or there is another one
        await assertKeepsAnActiveSuperAdmin(managerWith(['B']), 'a', { roleCode: 'CUSTOMER' });
        await assertKeepsAnActiveSuperAdmin(managerWith(['A', 'B']), 'a', { active: false });
        expect(queries[0]).toContain('FOR UPDATE');
        await expect(assertKeepsAnActiveSuperAdmin(managerWith(['A']), 'a', { roleCode: 'CUSTOMER' }))
            .rejects.toEqual(expect.objectContaining({ code: 'last_super_admin' }));
        // Without a super admin role in the configuration there is nothing to keep
        const previous = config.SERVER.SUPER_ADMIN_ROLE;
        (config.SERVER as any).SUPER_ADMIN_ROLE = null;
        try {
            await assertKeepsAnActiveSuperAdmin(managerWith(['A']), 'a', { active: false });
        } finally {
            config.SERVER.SUPER_ADMIN_ROLE = previous;
        }
    });

    it('the seed wants the three system roles (without repeats)', () => {
        const roles = desiredRoles(config);
        expect(roles.map(role => [role.code, role.systemKey, role.level])).toEqual([
            [SUPER, 'super_admin', 100], [config.ROLES.ADMIN_ROLE, 'admin', 80], [config.ROLES.CLIENT_ROLE, 'client', 10],
        ]);
        expect(roles[0]).toEqual(expect.objectContaining({ name: 'Super administrator', isPublic: false }));
        expect(roles[2]).toEqual(expect.objectContaining({ name: 'Client', isPublic: true }));
        expect(roles[2].description).toMatch(/register/);
        // The same code for two system roles is one role
        expect(desiredRoles({ ...config, ROLES: { ...config.ROLES, ADMIN_ROLE: SUPER } }).map(role => role.code)).toEqual([SUPER, config.ROLES.CLIENT_ROLE]);
    });
});

describe('requirePermission and the scope "own"', () => {
    afterEach(() => jest.restoreAllMocks());

    it('the middleware: 401 without JWT, 403 without the permission, next() with the scope, next(error) when the check fails', async () => {
        useRoles(FAKE_ROLES);
        const run = async (jwt: any) => {
            const req = fakeRequest();
            const res = fakeResponse();
            res.locals.jwtData = jwt;
            const next = jest.fn();
            await requirePermission('sample_item.create')(req, res, next);
            return { res, next };
        };
        expect((await run(null)).res.statusCode).toBe(401);
        expect((await run({ id: 1, role: '' })).res.statusCode).toBe(401);
        expect((await run({ id: 1, role: 'ANALYST' })).res.statusCode).toBe(403);
        const allowed = await run({ id: 1, role: 'CUSTOMER' });
        expect(allowed.next).toHaveBeenCalledWith();
        expect(permissionScopeOf(allowed.res, 'sample_item.create')).toBe('all');
        expect(permissionScopeOf(allowed.res, 'other.key')).toBeNull();
        expect(permissionScopeOf({} as any, 'other.key')).toBeNull();

        jest.spyOn(PermissionService.prototype, 'check').mockRejectedValueOnce(new Error('no database'));
        const failed = await run({ id: 1, role: 'CUSTOMER' });
        expect(failed.next).toHaveBeenCalledWith(expect.any(Error));
    });

    class SampleItem {}
    const alice = { id: 'alice', email: 'alice@example.com', role: 'CUSTOMER' };
    const handler = (parts: { body?: any; owner?: boolean; permission?: string; dynamic?: boolean }) => {
        const req = fakeRequest({ body: parts.body ?? {}, query: { id: '2' } as any });
        const res = fakeResponse();
        withLocals(req, res, alice);
        let builder = new RequestHandlerBuilder(res, req).setAdapter(new PlainAdapter(req)).setMethod('test')
            .requirePermission(parts.permission ?? 'sample_item.get_all');
        if (parts.owner) builder = builder.setOwnerField('user_id');
        if (parts.dynamic) builder = builder.setDynamicRoleValidationByEntityField([['ANALYST', 'user_id']]);
        return { reqHandler: builder.build(), res };
    };
    const rows = () => [{ id: 1, code: 'A', name: 'mine', user_id: 'alice' }, { id: 2, code: 'B', name: 'theirs', user_id: 'bob' }];

    it('a role with the scope "own" only reads, changes and creates its own rows; a route without an owner field refuses it', async () => {
        jest.spyOn(PermissionService.prototype, 'check').mockResolvedValue({ allowed: true, scope: 'own' });

        const list = handler({ owner: true });
        await new GenericController(SampleItem, new FakeRepository(rows())).getAll(list.reqHandler);
        expect(list.res.statusCode).toBe(200);
        expect(list.res.body.data.map((row: any) => row.name)).toEqual(['mine']);

        const fromDynamicField = handler({ dynamic: true });
        await new GenericController(SampleItem, new FakeRepository(rows())).getAll(fromDynamicField.reqHandler);
        expect(fromDynamicField.res.body.data.map((row: any) => row.name)).toEqual(['mine']);

        const other = handler({ owner: true, permission: 'sample_item.get_by_id' });
        await new GenericController(SampleItem, new FakeRepository(rows())).getById(other.reqHandler);
        expect(other.res.statusCode).toBe(403);

        const repository = new FakeRepository([]);
        const created = handler({ owner: true, permission: 'sample_item.create', body: { code: 'C', name: 'new', user_id: 'bob' } });
        await new GenericController(SampleItem, repository).insert(created.reqHandler);
        expect(created.res.statusCode).toBe(200);
        expect(repository.rows[0].user_id).toBe('alice');

        const noOwner = handler({});
        await new GenericController(SampleItem, new FakeRepository(rows())).getAll(noOwner.reqHandler);
        expect(noOwner.res.statusCode).toBe(403);
        expect(noOwner.res.body.info).toMatch(/only for your own rows/);
    });

    it('multi-tenant: a role of a company with a permission of the whole platform only reaches its own rows (never the ones of another company)', async () => {
        const service = getPermissionService();
        const key = 'sample_item.get_all';
        const permissions = new Map([[key, 'all'], ['org.rows', 'all']]);
        const role = (code: string, systemKey: string | null) => [code, { code, level: 50, systemKey, permissions }];
        jest.spyOn(service as any, 'current').mockResolvedValue({
            roles: new Map([role('admin', 'admin'), role('org_owner', 'owner'), role('CUSTOMER', 'client'), role('operations', null)] as any),
            catalog: [{ key, scope: 'platform' }, { key: 'org.rows', scope: 'organization' }],
        });
        jest.spyOn(service as any, 'companyRoles').mockResolvedValue(new Map([role('support', null)] as any));
        const namesFor = async (roleCode: string, org: string | null) => {
            const list = handler({ owner: true });
            Object.assign(list.res.locals.jwtData, { role: roleCode, org });
            await new GenericController(SampleItem, new FakeRepository(rows())).getAll(list.reqHandler);
            return list.res.body.data.map((row: any) => row.name);
        };
        setTenancyModeForTests('multi');
        try {
            for (const code of ['org_owner', 'admin', 'CUSTOMER', 'support']) expect({ code, names: await namesFor(code, 'company-1') }).toEqual({ code, names: ['mine'] });
            // The role of a company given on the platform reaches no more; a role of the platform and the super admin do
            expect(await namesFor('admin', null)).toEqual(['mine']);
            expect((await namesFor('operations', null)).length).toBe(rows().length);
            expect((await namesFor(SUPER, null)).length).toBe(rows().length);
            // The rows of an organization permission are already the ones of the company
            expect(await service.isPlatformPermissionOfCompanyRole('org_owner', 'org.rows', 'company-1')).toBe(false);
        } finally {
            setTenancyModeForTests(null);
        }
        expect(await service.isPlatformPermissionOfCompanyRole('admin', key, null)).toBe(false);
    });

    it('who manages or gives roles can read them, without writing it in the role; nothing else comes along', async () => {
        const service = getPermissionService();
        const role = (code: string, keys: string[]) => [code, { code, level: 50, systemKey: null, permissions: new Map(keys.map(key => [key, 'all'])) }];
        jest.spyOn(service as any, 'current').mockResolvedValue({ roles: new Map([role('giver', ['role.assign']), role('manager', ['role.manage']), role('reader', ['user.get_all'])] as any), catalog: [] });
        for (const code of ['giver', 'manager']) {
            expect(await service.check(code, 'role.get_all')).toEqual({ allowed: true, scope: 'all' });
            expect((await service.permissionsOf(code)).map(permission => permission.key)).toContain('role.get_all');
        }
        expect((await service.check('giver', 'role.manage')).allowed).toBe(false);
        expect((await service.check('reader', 'role.get_all')).allowed).toBe(false);
    });

    it('multi-tenant: the roles of the people of a company (admin, owner) are not given on the platform, and a screen knows which ones it may offer', async () => {
        const info = (code: string, level: number, systemKey: string | null, keys: string[] = []) =>
            ({ code, level, systemKey, permissions: new Map(keys.map(key => [key, 'all'])) }) as any;
        const boss = actor(80);
        const held = new Map([['user.get_all', 'all']]) as any;
        setTenancyModeForTests('multi');
        try {
            for (const code of ['admin', 'owner']) {
                expect(() => assertOpensThePlatform(info(code, 60, code))).toThrow(expect.objectContaining({ code: 'company_role' }));
                expect(canGiveOnPlatform(actor(100, true), info(code, 60, code), held)).toBe(false);
            }
            expect(() => assertOpensThePlatform(info('CUSTOMER', 10, 'client'))).not.toThrow();
            expect(canGiveOnPlatform(boss, info('reader', 40, null, ['user.get_all']), held)).toBe(true);
            // A level that is not below, or a permission it does not hold
            expect(canGiveOnPlatform(boss, info('peer', 80, null), held)).toBe(false);
            expect(canGiveOnPlatform(boss, info('payer', 40, null, ['payment.update']), held)).toBe(false);
            // The default role of new accounts: given without holding its permissions, but only below the own level
            const client = { ...info('CUSTOMER', 10, 'client', ['payment.update', 'document.get_all']), isDefault: true };
            expect(canGiveOnPlatform(boss, client, held)).toBe(true);
            expect(() => assertCanAssignRole(boss, 'other', 10, client, held)).not.toThrow();
            expect(() => assertHoldsPermissionsOf(boss, client, held)).not.toThrow();
            expect(canGiveOnPlatform(actor(10), client, held)).toBe(false);
            expect(() => assertCanAssignRole(actor(10), 'other', 5, client, held)).toThrow(expect.objectContaining({ code: 'forbidden_level' }));
        } finally {
            setTenancyModeForTests(null);
        }
        // One company: the admin is the administrator of the app
        expect(() => assertOpensThePlatform(info('admin', 80, 'admin'))).not.toThrow();
        expect(ROLE_RULES.codes.company_role).toBeDefined();
    });

    it('an action route with requirePermission: 403 without it, viewer.scope says "own" or "all"', async () => {
        class Probe extends ActionController {
            constructor() { super(SampleItem); }
            act(reqHandler: any) { return this.run(reqHandler, null, async ({ viewer, httpExec }) => httpExec.successAction({ scope: viewer.scope }, 'GET_SUCCESS')); }
            protected answerError(reqHandler: any, error: unknown) { return this.httpExec(reqHandler).generalError(error); }
        }
        const probe = new Probe();
        const call = async (decision: any, owner: boolean) => {
            jest.spyOn(PermissionService.prototype, 'check').mockResolvedValueOnce(decision);
            const { reqHandler, res } = handler({ owner });
            await probe.act(reqHandler);
            return res;
        };
        expect((await call({ allowed: false, scope: null }, false)).statusCode).toBe(403);
        expect((await call({ allowed: true, scope: 'all' }, false)).body.data).toEqual({ scope: 'all' });
        expect((await call({ allowed: true, scope: 'own' }, true)).body.data).toEqual({ scope: 'own' });
    });
});

describe('The bodies and answers of the role routes', () => {
    it('parseRoleInput: what a new role needs, and what a change may send', () => {
        expect(parseRoleInput({ code: ' sales ', name: ' Sales ', level: 30, description: ' Sells ', is_public: true, is_default: false }, true))
            .toEqual({ code: 'sales', name: 'Sales', level: 30, description: 'Sells', is_public: true, is_default: false });
        expect(parseRoleInput({ name: 'Other' }, false)).toEqual(expect.objectContaining({ name: 'Other' }));
        expect(parseRoleInput({ description: null }, false).description).toBeNull();
        expect(parseRoleInput({ description: '  ' }, false).description).toBeNull();
        for (const [body, creating, message] of [
            [null, true, /JSON object/], [[], true, /JSON object/], [{ name: 'x', level: 10 }, true, /code is required/],
            [{ code: 'bad code', name: 'x', level: 10 }, true, /code is required/], [{ code: 'ok', level: 10 }, true, /name is required/],
            [{ code: 'ok', name: 'x'.repeat(151), level: 10 }, true, /name is required/], [{ code: 'ok', name: 'x' }, true, /level is required/],
            [{ code: 'ok', name: 'x', level: 100 }, true, /level/], [{ code: 'ok', name: 'x', level: 1.5 }, true, /level/],
            [{ description: 5 }, false, /description/], [{ description: 'x'.repeat(501) }, false, /description/],
            [{ is_public: 'yes' }, false, /is_public/], [{}, false, /at least one/],
        ] as Array<[unknown, boolean, RegExp]>) {
            expect(() => parseRoleInput(body, creating)).toThrow(message);
        }
    });

    it('parsePermissionGrants and parseRoleAssignment', () => {
        expect(parsePermissionGrants({ permissions: ['doc.read', { key: 'doc.update', scope: 'own' }, { key: 'doc.read' }] }))
            .toEqual([{ key: 'doc.read', scope: 'all' }, { key: 'doc.update', scope: 'own' }]);
        expect(parsePermissionGrants({ permissions: [] })).toEqual([]);
        expect(() => parsePermissionGrants({})).toThrow(/permissions must be a list/);
        expect(() => parsePermissionGrants({ permissions: new Array(501).fill('doc.read') })).toThrow(/up to 500/);
        expect(() => parsePermissionGrants({ permissions: ['Bad Key'] })).toThrow(/every permission/);
        expect(() => parsePermissionGrants({ permissions: [{ key: 'doc.read', scope: 'some' }] })).toThrow(/every permission/);
        expect(parseRoleAssignment({ role_code: ' CUSTOMER ' })).toBe('CUSTOMER');
        expect(() => parseRoleAssignment({ role_code: 'not valid!' })).toThrow(/role_code is required/);
        expect(() => parseRoleAssignment(undefined)).toThrow(RoleRuleError);
    });

    it('the answers: roles, permissions, /me/permissions and the rules mapped to their status', async () => {
        useRoles(FAKE_ROLES);
        const customer = (await getPermissionService().roleOf('CUSTOMER'))!;
        expect(roleToResponse(customer, 'en')).toEqual(expect.objectContaining({ code: 'CUSTOMER', system_key: 'client', permission_count: 4 }));
        expect(roleToResponse(customer, 'en', true).permissions.map((p: any) => p.key)).toContain('ui.products');
        expect(permissionToResponse({ key: 'ui.x', module: 'm', description: null, scoped: false })).toEqual({ key: 'ui.x', module: 'm', name: null, description: null, texts: null, scoped: false, scope: 'platform', is_ui: true });
        const mine = myPermissionsToResponse(customer, 'CUSTOMER', 10, [{ key: 'doc.read', scope: 'own' }, { key: 'ui.home', scope: 'all' }], 'es');
        expect(mine).toEqual({ role: { code: 'CUSTOMER', name: 'Customer', level: 10, system_key: 'client', description: 'public' }, permissions: [{ key: 'doc.read', scope: 'own' }], ui: ['ui.home'] });
        expect(myPermissionsToResponse(null, 'GONE', 0, [], 'es').role).toEqual({ code: 'GONE', name: null, level: 0, system_key: null, description: null });

        const statusOf = async (code: any) => {
            const res = fakeResponse();
            await answerRuleError(new HttpAction(res), new RoleRuleError(code, 'why'), ROLE_RULES);
            return res.statusCode;
        };
        expect(await Promise.all(['forbidden_level', 'self_change', 'permission_not_held', 'scope_not_held', 'system_role'].map(statusOf))).toEqual([403, 403, 403, 403, 403]);
        expect(await Promise.all(['last_super_admin', 'role_in_use', 'code_taken'].map(statusOf))).toEqual([409, 409, 409]);
        expect(await statusOf('not_found')).toBe(404);
        expect(await Promise.all(['unknown_role', 'unknown_permission', 'scope_not_supported', 'invalid'].map(statusOf))).toEqual([400, 400, 400, 400]);
        expect(await answerRuleError(new HttpAction(fakeResponse()), new Error('other'), ROLE_RULES)).toBeNull();
    });
});

describe('The mandatory audit', () => {
    afterEach(() => { config.AUDIT.ENABLED = true; jest.restoreAllMocks(); });

    it('knows the security events and the actions the modules declare', () => {
        expect(isSecurityAction('user.logged_in')).toBe(true);
        expect(isSecurityAction('entity.created')).toBe(false);
        moduleRegistry.register(defineModule({ name: 'audit-probe', version: '1.0.0', description: 'x', auditedActions: ['probe.done'] }));
        expect(isMandatoryAuditAction('probe.done')).toBe(true);
        expect(isMandatoryAuditAction('role.created')).toBe(true);
        expect(isMandatoryAuditAction('entity.updated')).toBe(false);
    });

    it('with AUDIT.ENABLED=false it writes the security events and the declared actions, and nothing else', async () => {
        const inserted: any[] = [];
        const manager: any = { getRepository: () => ({ insert: async (row: any) => { inserted.push(row); } }) };
        config.AUDIT.ENABLED = false;
        const context = { actorId: 'u1', actorRole: 'R', ipAddress: null, requestId: null };
        await AuditRecorder.recordAudit({ action: 'user.logged_in', context }, manager);
        await AuditRecorder.recordAudit({ action: 'probe.done', context }, manager);
        await AuditRecorder.recordAudit({ action: 'custom.event', security: true, context }, manager);
        await AuditRecorder.recordAudit({ action: 'entity.created', context }, manager);
        expect(inserted.map(row => [row.action, row.is_security])).toEqual([['user.logged_in', true], ['probe.done', false], ['custom.event', true]]);
        config.AUDIT.ENABLED = true;
        await AuditRecorder.recordAudit({ action: 'entity.created', context }, manager);
        expect(inserted[3]).toEqual(expect.objectContaining({ action: 'entity.created', is_security: false }));
        expect(AuditRecorder.auditRowOf({ action: 'user.logged_in', security: false, context }).is_security).toBe(false);
    });

    it('the subscribers: the new events, the declared ones (generic), and a reload with the modules turned on and off', async () => {
        const recorded: any[] = [];
        jest.spyOn(AuditRecorder, 'recordAudit').mockImplementation(async (entry: any) => { recorded.push(entry); });
        const bus = new EventBus<any>(() => undefined);
        registerAuditSubscribers(bus);
        const context = { actorId: 'admin', actorRole: 'R', ipAddress: null, requestId: null };
        await bus.publish('user.logged_out', { userId: 'u1', sessionId: 's1', context });
        await bus.publish('session.revoked', { userId: 'u1', sessionId: null, reason: 'logout_all', context });
        await bus.publish('role.created', { roleCode: 'sales', level: 30, context });
        await bus.publish('role.updated', { roleCode: 'sales', changes: { level: { from: 30, to: 40 } }, context });
        await bus.publish('role.deleted', { roleCode: 'sales', context });
        await bus.publish('role.permissions_changed', { roleCode: 'sales', added: ['a.b'], removed: [], changed: [], context });
        await bus.publish('probe.done', { orderId: 9, context });
        await bus.publish('config.changed', { file: 'tenshi-config.json', changed: ['MODULES.ai', 'MODULES.nothing_here', 'AI.MODEL'], needRestart: [] });
        expect(recorded.map(entry => entry.action)).toEqual(['user.logged_out', 'session.revoked', 'role.created', 'role.updated', 'role.deleted',
            'role.permissions_changed', 'probe.done', 'config.changed', 'module.enabled', 'module.disabled']);
        expect(recorded[0]).toEqual(expect.objectContaining({ entity: 'User', entityId: 'u1', changes: { session_id: 's1' } }));
        expect(recorded[6]).toEqual(expect.objectContaining({ entityId: null, changes: { orderId: 9 } }));
        expect(recorded[7]).toEqual(expect.objectContaining({ entity: 'Config', changes: { changed: ['MODULES.ai', 'MODULES.nothing_here', 'AI.MODEL'], need_restart: [] } }));
        expect(recorded[8]).toEqual(expect.objectContaining({ entity: 'Module', entityId: 'ai' }));
        expect(genericAuditEntry({ paymentId: 5, userId: 'u', context })).toEqual({ entityId: 5, changes: { paymentId: 5, userId: 'u' } });
        expect(genericAuditEntry(undefined)).toEqual({ entityId: null, changes: {} });
    });

    it('the security events are kept longer, never less than the ordinary rows (0 = forever)', () => {
        const withAudit = (RETENTION_DAYS: number, SECURITY_RETENTION_DAYS: number) => ({ ...config, AUDIT: { ...config.AUDIT, RETENTION_DAYS, SECURITY_RETENTION_DAYS } }) as any;
        expect(securityRetentionDays(withAudit(365, 730))).toBe(730);
        expect(securityRetentionDays(withAudit(365, 30))).toBe(365);
        expect(securityRetentionDays(withAudit(0, 730))).toBe(0);
        expect(securityRetentionDays(withAudit(365, 0))).toBe(0);
        expect(securityRetentionDays(withAudit(Number.NaN, 10))).toBe(0);
        expect(securityRetentionDays()).toBeGreaterThan(0);
    });

    it('a change of ROLES.* empties the cache of the roles', async () => {
        const invalidate = jest.spyOn(PermissionService.prototype, 'invalidate');
        const bus = new EventBus<any>(() => undefined);
        registerConfigReactions(bus);
        await bus.publish('config.changed', { file: 'x', changed: ['EMAIL.PROVIDER'], needRestart: [] });
        expect(invalidate).not.toHaveBeenCalled();
        await bus.publish('config.changed', { file: 'x', changed: ['ROLES.CACHE_CHECK_SECONDS'], needRestart: [] });
        expect(invalidate).toHaveBeenCalledTimes(1);
    });
});

describe('Sessions without a database', () => {
    it('the JWT carries the id of the session, and an ended session stops its tokens (memory store)', async () => {
        clearTokenCacheForTests();
        const token = JWTService.generateToken({ id: 'u1', email: 'a@example.com', role: 'CUSTOMER', sid: 'session-1' });
        expect((jsonwebtoken.decode(token) as any).sid).toBe('session-1');
        expect((jsonwebtoken.decode(JWTService.generateToken({ id: 'u1', email: 'a@example.com', role: 'CUSTOMER', sid: '' })) as any).sid).toBeUndefined();
        const iat = Math.floor(Date.now() / 1000);
        expect(await isAccessTokenRevoked(token, 'u1', iat, 'session-1')).toBe(false);
        await markSessionsEnded(['session-1', '']);
        await markSessionsEnded([]);
        expect(await isAccessTokenRevoked(token, 'u1', iat, 'session-1')).toBe(true);
        // A token without a session (signed before 2.0) is not affected
        expect(await isAccessTokenRevoked(signAccessToken({ id: 'u1' }), 'u1', iat)).toBe(false);
        clearTokenCacheForTests();
    });

    it('the stamps before a database, and the activity of a session without a connection', async () => {
        clearStampsForTests();
        expect(stampsAgeMs()).toBe(Infinity);
        expect(stampOf('sessions')).toBe(0);
        // The unit tests have no database: the known values stay (none), and the read time is kept
        await refreshStamps();
        expect(stampsAgeMs()).toBeLessThan(60_000);
        clearStampsForTests();
        expect(touchSessionActivity(undefined)).toBe(false);
        expect(touchSessionActivity('session-1')).toBe(false);
    });

    it('the answers of the sessions and the filters of the login report', () => {
        const now = new Date();
        const session: any = {
            id: 's1', method: 'password', provider: null, two_factor: 0, ip_address: '203.0.113.5', user_agent: 'jest', device: null,
            started_at: now, last_activity_at: now, expires_at: new Date(now.getTime() + 60_000), ended_at: null, end_reason: null,
        };
        expect(isSessionActive(session)).toBe(true);
        expect(isSessionActive({ ...session, ended_at: now })).toBe(false);
        expect(isSessionActive({ ...session, expires_at: new Date(now.getTime() - 1) })).toBe(false);
        expect(sessionToResponse(session, 's1')).toEqual(expect.objectContaining({ id: 's1', two_factor: false, active: true, current: true }));
        expect(sessionToResponse(session).current).toBe(false);
        expect(loginReportToResponse({ user_id: 'u', day: '2026-01-02', first_login: now, last_login: now, logins: 2, session_seconds: 90 }))
            .toEqual({ user_id: 'u', day: '2026-01-02', first_login: now, last_login: now, logins: 2, approx_session_seconds: 90 });
        expect(deviceOf({ platform: 'Android', environment: 'app', userAgent: null, language: null, screenResolution: null })).toBe('Android app');
        expect(deviceOf({ platform: null, environment: null } as any)).toBeNull();
        expect(deviceOf(null)).toBeNull();

        const filters = (query: any) => loginReportFilters(fakeRequest({ query }));
        expect(filters({})).toBeNull();
        expect(filters({ from: 'nope', to: '2026-01-02' })).toBeNull();
        expect(filters({ from: '2026-01-02', to: '2026-01-01' })).toBeNull();
        expect(filters({ from: '2025-01-01', to: '2026-06-01' })).toBeNull();
        expect(filters({ from: '2026-01-01', to: '2026-01-31', user_id: ' u1 ' })).toEqual({ from: new Date('2026-01-01'), to: new Date('2026-01-31'), userId: 'u1' });
    });
});
