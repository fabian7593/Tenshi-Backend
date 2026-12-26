import jsonwebtoken from 'jsonwebtoken';
import { EntitySchema } from 'typeorm';
import ConfigManager, { normalizeTenancyConfig } from '@TenshiJS/config/ConfigManager';
import { restartKeysOf } from '@TenshiJS/config/ConfigReload';
import { defineModule, tenantEntityOf } from '@TenshiJS/modules/defineModule';
import { ModuleRegistry, moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import GenericRepository from '@TenshiJS/generics/Repository/GenericRepository';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import JWTService from '@TenshiJS/helpers/JWT';
import { eventBus } from '@TenshiJS/events/EventBus';
import { eventContextOf } from '@TenshiJS/events/EventContext';
import { registerAuditSubscribers } from '@TenshiJS/audit/AuditSubscribers';
import { isSecurityAction } from '@TenshiJS/audit/SecurityEvents';
import { getPermissionService, systemKeyOfCode, systemRoleLevel } from '@TenshiJS/rbac/PermissionService';
import { desiredRoles } from '@TenshiJS/rbac/RbacSeeder';
import {
    RoleRuleError, actorOf, assertCanAssignRole, assertCanGiveInOrganization, assertHoldsPermissionsOf, assertKeepsAnActiveOwner,
    assertKeepsAnActiveSuperAdmin, assertKeepsOrganizationOwners, ownerRoleCode, permissionsHeldBy,
} from '@TenshiJS/rbac/RoleGuard';
import { parseRoleInput } from '@TenshiJS/builtin/role/validations/RoleValidations';
import { roleToResponse } from '@TenshiJS/builtin/role/dtos/RoleDTO';
import { fixTenancyModeAtStart, isMultiTenant, setTenancyModeForTests, tenancyMode, tenancyModeIn, tenancyProblems } from '@TenshiJS/tenancy/Tenancy';
import {
    TenantRequiredError, currentOrganizationId, currentTenantScope, requiredTenant, runWithTenant, withoutTenant,
} from '@TenshiJS/tenancy/TenantContext';
import { entityNameOf, tenantColumnOf } from '@TenshiJS/tenancy/TenantEntities';
import { organizationClaims, organizationOfToken, requestIdentityOf } from '@TenshiJS/tenancy/TenantClaims';
import { answerRuleError } from '@TenshiJS/errors/answerRuleError';
import { ORGANIZATION_RULES } from '@TenshiJS/builtin/organization/utils/OrganizationErrorRules';
import { activeOrganizationOf } from '@TenshiJS/builtin/organization/controllers/OrganizationController';
import {
    OrganizationRuleError, invitationIdParam, organizationIdOf, parseInvitation, parseInvitationResend, parseInvitationToken, parseMemberChange,
    parseNewMember, parseOrganizationName, parseSwitchTarget, rowIdOf,
} from '@TenshiJS/builtin/organization/validations/OrganizationValidations';
import { canResendInvitation, invitationState } from '@TenshiJS/builtin/organization/utils/InvitationState';
import { OrganizationService } from '@TenshiJS/builtin/organization/services/OrganizationService';
import { RoleService } from '@TenshiJS/builtin/role/services/RoleService';
import OrganizationDTO from '@TenshiJS/builtin/organization/dtos/OrganizationDTO';
import OrganizationMemberDTO from '@TenshiJS/builtin/organization/dtos/OrganizationMemberDTO';
import OrganizationInvitationDTO from '@TenshiJS/builtin/organization/dtos/OrganizationInvitationDTO';
import { fakeRequest, fakeResponse } from '../support/http';
import { restoreRoles, useRoles } from '../support/fakeRoles';

/*
    without a database: the configuration of the tenancy, the context of the organization
    (AsyncLocalStorage), the tenant entities, the claims and the effective role, the filter of
    GenericRepository (with a fake EntityManager), the rule of the last owner and the bodies of the
    routes of the organizations.
*/

const config = ConfigManager.getInstance().getConfig();
const SUPER = config.SERVER.SUPER_ADMIN_ROLE as string;
const ORG = '11111111-1111-4111-8111-111111111111';

class Note { id!: number; title!: string; tenant_id!: string | null; is_deleted!: boolean; }
class Shared { id!: number; }

moduleRegistry.register(defineModule({ name: 'unit_tenant', version: '1', description: 'unit', tenantEntities: [Note] }));

// The roles of the permission service: the client role (public) with one permission; no owner role
beforeAll(() => useRoles([{ code: 'CUSTOMER', is_public: true, modules: [{ name: 'DOCUMENT', function_list: ['GET_ALL'] }] }]));
afterAll(() => restoreRoles());
afterEach(() => setTenancyModeForTests(null));

describe('the tenancy of the configuration', () => {
    it('TENANCY has safe defaults, keeps an unknown mode to refuse it, and its mode is a restart key', () => {
        const roles = config.ROLES;
        const shapes = { USERS_CAN_CREATE_ORGANIZATIONS: true, MAX_OWNED_ORGANIZATIONS: 5, SIGNUP_CREATES_ORGANIZATION: false, SEATS: true, ORG_CUSTOM_ROLES: false, MEMBERS_DIRECT_ADD: false, SUPPORT_ACCESS: 'read', SUPPORT_SESSION_MINUTES: 60, ORG_BRANDING: 'off', SUB_ACCOUNTS: false, SUB_ACCOUNT_BILLING: 'parent', SUB_ACCOUNT_CREDITS: 'shared', MAX_CLIENT_WORKSPACES: 25, AGENCY_OWNER_ACCESS: 'all', CUSTOM_DOMAINS: false, CUSTOM_DOMAIN_TARGET: '' };
        expect(normalizeTenancyConfig(undefined, roles)).toEqual({ MODE: 'single', OWNER_ROLE: 'org_owner', MEMBER_ROLE: roles.CLIENT_ROLE, INVITATION_TTL_HOURS: 72, INVITATION_MAX_RESENDS: 5, ...shapes });
        expect(normalizeTenancyConfig({ MODE: ' MULTI ', OWNER_ROLE: 'boss', MEMBER_ROLE: 'MEMBER', INVITATION_TTL_HOURS: 9999 }, roles))
            .toEqual({ MODE: 'multi', OWNER_ROLE: 'boss', MEMBER_ROLE: 'MEMBER', INVITATION_TTL_HOURS: 720, INVITATION_MAX_RESENDS: 5, ...shapes });
        expect(normalizeTenancyConfig({ MAX_OWNED_ORGANIZATIONS: 3, ORG_BRANDING: 'white_label', SEATS: false }, roles))
            .toEqual(expect.objectContaining({ MAX_OWNED_ORGANIZATIONS: 3, ORG_BRANDING: 'white_label', SEATS: false }));
        expect(normalizeTenancyConfig({ ORG_BRANDING: 'rainbow' }, roles).ORG_BRANDING).toBe('off');
        // The agency shape: billing is "parent" unless "each" is written; a typo is kept so the start refuses it
        expect(normalizeTenancyConfig({ SUB_ACCOUNT_BILLING: ' EACH ', SUB_ACCOUNTS: true }, roles)).toEqual(expect.objectContaining({ SUB_ACCOUNT_BILLING: 'each', SUB_ACCOUNTS: true }));
        expect(normalizeTenancyConfig({ SUB_ACCOUNT_BILLING: 'both' }, roles).SUB_ACCOUNT_BILLING).toBe('both');
        expect(tenancyProblems({ ...config, TENANCY: { ...config.TENANCY, SUB_ACCOUNT_BILLING: 'both' as any } })[0]).toMatch(/SUB_ACCOUNT_BILLING.*parent.*each/);
        // The most client workspaces without billing: 25 by default, 0 = no limit, a whole number up to 10000
        expect(normalizeTenancyConfig({ MAX_CLIENT_WORKSPACES: 0 }, roles).MAX_CLIENT_WORKSPACES).toBe(0);
        expect(normalizeTenancyConfig({ MAX_CLIENT_WORKSPACES: 99999 }, roles).MAX_CLIENT_WORKSPACES).toBe(10000);
        expect(tenancyProblems({ ...config, TENANCY: { ...config.TENANCY, MAX_CLIENT_WORKSPACES: -1 } })[0]).toMatch(/MAX_CLIENT_WORKSPACES/);
        // 2.1p: the default rule of an agency owner: "all" by default, "none" turns it off, anything else stops the start
        expect(normalizeTenancyConfig({ AGENCY_OWNER_ACCESS: ' NONE ' }, roles).AGENCY_OWNER_ACCESS).toBe('none');
        expect(normalizeTenancyConfig({ AGENCY_OWNER_ACCESS: '' }, roles).AGENCY_OWNER_ACCESS).toBe('all');
        expect(tenancyProblems({ ...config, TENANCY: { ...config.TENANCY, AGENCY_OWNER_ACCESS: 'none' } })).toEqual([]);
        expect(tenancyProblems({ ...config, TENANCY: { ...config.TENANCY, AGENCY_OWNER_ACCESS: 'some' as any } })[0]).toMatch(/AGENCY_OWNER_ACCESS.*all.*none/);
        // 2.1q: the custom domains are off, and their target is kept as a host name is written (lower case, no final dot)
        expect(normalizeTenancyConfig({ CUSTOM_DOMAINS: true, CUSTOM_DOMAIN_TARGET: ' Domains.MySaaS.com. ' }, roles))
            .toEqual(expect.objectContaining({ CUSTOM_DOMAINS: true, CUSTOM_DOMAIN_TARGET: 'domains.mysaas.com' }));
        // Support visits: read by default, an unknown value falls back to read, the minutes stay between 5 and 480
        expect(normalizeTenancyConfig({ SUPPORT_ACCESS: 'write' }, roles).SUPPORT_ACCESS).toBe('write');
        expect(normalizeTenancyConfig({ SUPPORT_ACCESS: 'off' }, roles).SUPPORT_ACCESS).toBe('off');
        expect(normalizeTenancyConfig({ SUPPORT_ACCESS: 'root' }, roles).SUPPORT_ACCESS).toBe('read');
        expect(normalizeTenancyConfig({ SUPPORT_SESSION_MINUTES: 1 }, roles).SUPPORT_SESSION_MINUTES).toBe(5);
        expect(normalizeTenancyConfig({ SUPPORT_SESSION_MINUTES: 9999 }, roles).SUPPORT_SESSION_MINUTES).toBe(480);
        expect(normalizeTenancyConfig({ SUPPORT_SESSION_MINUTES: 90 }, roles).SUPPORT_SESSION_MINUTES).toBe(90);
        expect(normalizeTenancyConfig({ INVITATION_MAX_RESENDS: 999 }, roles).INVITATION_MAX_RESENDS).toBe(50);
        expect(normalizeTenancyConfig({ INVITATION_MAX_RESENDS: 0 }, roles).INVITATION_MAX_RESENDS).toBe(0);
        expect(normalizeTenancyConfig({ INVITATION_MAX_RESENDS: -3 }, roles).INVITATION_MAX_RESENDS).toBe(5);
        expect(normalizeTenancyConfig({ MODE: 'mutli' }, roles).MODE).toBe('mutli');
        expect(tenancyProblems({ ...config, TENANCY: { ...config.TENANCY, MODE: 'mutli' as any } })[0]).toMatch(/single.*multi/);
        expect(tenancyProblems(config)).toEqual([]);
        expect(tenancyProblems({ ...config, TENANCY: { ...config.TENANCY, MODE: 'multi' }, MODULES: { organizations: false } })[0]).toMatch(/MODULES.organizations/);
        expect(new ModuleRegistry().problems({ ...config, TENANCY: { ...config.TENANCY, MODE: 'nope' as any } })).toHaveLength(1);
        expect(restartKeysOf(['TENANCY.MODE', 'TENANCY.INVITATION_TTL_HOURS'])).toEqual(['TENANCY.MODE']);
    });

    it('the process keeps the mode it read at start', () => {
        expect(tenancyModeIn(null)).toBe('single');
        expect(tenancyMode()).toBe('single');
        expect(fixTenancyModeAtStart({ ...config, TENANCY: { ...config.TENANCY, MODE: 'multi' } })).toBe('multi');
        expect(isMultiTenant()).toBe(true);
        setTenancyModeForTests(null);
        expect(isMultiTenant()).toBe(false);
    });
});

describe('the organization of the running code', () => {
    it('runWithTenant keeps it across awaits; requiredTenant fails closed; withoutTenant needs a reason and is audited', async () => {
        expect(currentTenantScope()).toBeNull();
        expect(() => requiredTenant('Note')).toThrow(TenantRequiredError);
        await runWithTenant(ORG, async () => {
            await new Promise(resolve => setImmediate(resolve));
            expect(currentOrganizationId()).toBe(ORG);
            expect(requiredTenant('Note')).toBe(ORG);
        });
        expect(runWithTenant('', () => currentOrganizationId())).toBeNull();
        expect(() => runWithTenant(null, () => requiredTenant('Note'))).toThrow(/POST \/me\/organization/);

        const publish = jest.spyOn(eventBus, 'publish').mockResolvedValue(undefined as any);
        try {
            await expect(withoutTenant('', async () => 1)).rejects.toThrow(/reason/);
            // The system (no actor): not audited
            expect(await withoutTenant('nightly job', async () => requiredTenant('Note'))).toBeNull();
            expect(publish).not.toHaveBeenCalled();
            const context = { actorId: 'u1', actorRole: SUPER, ipAddress: null, requestId: 'r1' };
            await runWithTenant(ORG, () => withoutTenant('support case 12', async () => {
                expect(requiredTenant('Note')).toBeNull();
                // A runWithTenant inside filters again
                expect(runWithTenant(ORG, () => requiredTenant('Note'))).toBe(ORG);
            }), context);
            expect(publish).toHaveBeenCalledWith('tenant.bypassed', { reason: 'support case 12', organizationId: ORG, context });
        } finally {
            publish.mockRestore();
        }
    });

    it('the tenant entities and their column come from defineModule', () => {
        expect(tenantColumnOf(Note)).toBe('tenant_id');
        expect(tenantColumnOf('Note')).toBe('tenant_id');
        expect(tenantColumnOf(Shared)).toBeNull();
        expect(entityNameOf(new EntitySchema({ name: 'schema_entity', columns: {} }))).toBe('schema_entity');
        expect(entityNameOf({ name: 'plain' })).toBe('plain');
        expect(entityNameOf(null)).toBe('entity');
        expect(tenantEntityOf({ entity: Shared, column: 'org_id' })).toEqual({ entity: Shared, column: 'org_id' });
        expect(tenantEntityOf({ entity: Shared })).toEqual({ entity: Shared, column: 'tenant_id' });
        expect(moduleRegistry.tenantEntities()).toEqual(expect.arrayContaining([{ entity: Note, column: 'tenant_id', declaredBy: 'unit_tenant' }]));

        const base = { name: 'probe', version: '1', description: 'probe' };
        expect(() => defineModule({ ...base, tenantEntities: 'Note' as any })).toThrow(/tenantEntities/);
        expect(() => defineModule({ ...base, tenantEntities: [{ entity: Note, column: 'bad column' }] })).toThrow(/tenant entity/);
        expect(() => defineModule({ ...base, tenantEntities: [null as any] })).toThrow(/tenant entity/);
        expect(() => defineModule({ ...base, activeWhen: true as any })).toThrow(/activeWhen/);
        expect(defineModule({ ...base, permissions: [{ key: 'probe.read', grantTo: ['owner'] }] })).toBeTruthy();
    });

    it('a module with activeWhen works only while it answers true', () => {
        const registry = new ModuleRegistry();
        let on = false;
        registry.register(defineModule({ name: 'gated', version: '1', description: 'gated', enabledByDefault: true, activeWhen: () => on }));
        expect(registry.isEnabled('gated')).toBe(true);
        expect(registry.isActive('gated')).toBe(false);
        on = true;
        expect(registry.isActive('gated')).toBe(true);
    });
});

describe('the organization in the token and the effective role', () => {
    it('single mode: the token as it is; multi: the role of the membership, the platform super admin keeps its own', async () => {
        const service = getPermissionService();
        // No database in this test: the company has no roles of its own
        jest.spyOn(service as any, 'companyRoles').mockResolvedValue(new Map());
        const token = { id: 'u1', email: 'ana@example.com', role: 'CUSTOMER', org: ORG, org_role: 'org_owner' };
        expect(organizationOfToken(token)).toBeNull();
        expect(requestIdentityOf(token)).toBe(token);
        expect(service.rolesOf(token)).toEqual(['CUSTOMER']);

        setTenancyModeForTests('multi');
        expect(organizationOfToken(token)).toEqual({ id: ORG, roleCode: 'org_owner' });
        expect(organizationOfToken({ ...token, org_role: '' })).toBeNull();
        expect(organizationClaims(null)).toEqual({});
        expect(service.rolesOf(token)).toEqual(['org_owner']);
        expect(service.rolesOf({ role: 'CUSTOMER' })).toEqual(['CUSTOMER']);
        expect(service.rolesOf({ ...token, role: SUPER })).toEqual([SUPER]);
        expect(service.rolesOf({ role: '' })).toEqual([]);
        const identity = requestIdentityOf(token);
        expect(identity).toEqual(expect.objectContaining({ role: 'org_owner', platform_role: 'CUSTOMER', org: ORG }));
        // The identity again (a second check) gives the same answer
        expect(service.rolesOf(identity)).toEqual(['org_owner']);
        expect((await actorOf(identity)).roleCode).toBe('org_owner');
        expect(systemKeyOfCode(config.TENANCY.OWNER_ROLE)).toBe('owner');
        expect(systemRoleLevel('owner')).toBe(70);

        // The tokens always sign the role of the platform, with the organization
        const signed = jsonwebtoken.decode(JWTService.generateToken(identity)) as any;
        expect(signed).toEqual(expect.objectContaining({ role: 'CUSTOMER', org: ORG, org_role: 'org_owner' }));
        expect(signed.platform_role).toBeUndefined();
        expect((jsonwebtoken.decode(JWTService.generateToken({ id: 'u1', email: 'a@example.com', role: 'CUSTOMER', org: ORG } as any)) as any).org).toBeUndefined();

        // The audit context carries the organization only when there is one
        const res: any = fakeResponse();
        res.locals.jwtData = identity;
        expect(eventContextOf(res).organizationId).toBe(ORG);
        res.locals.jwtData = { id: 'u1', role: 'CUSTOMER' };
        expect('organizationId' in eventContextOf(res)).toBe(false);
    });

    it('the seed creates the owner role only in multi-tenant mode', () => {
        const codes = (mode: 'single' | 'multi') => desiredRoles({ ...config, TENANCY: { ...config.TENANCY, MODE: mode } });
        expect(codes('single').map(role => role.systemKey)).not.toContain('owner');
        expect(codes('multi').find(role => role.systemKey === 'owner')).toEqual(expect.objectContaining({ code: config.TENANCY.OWNER_ROLE, level: 70, isPublic: false }));
    });
});

/** A fake EntityManager that records what GenericRepository asks for. */
function fakeManager(rows: any[] = [{ id: 1, title: 't', tenant_id: ORG, is_deleted: false }]) {
    const calls: Array<[string, any]> = [];
    const builder: any = new Proxy({}, {
        get: (_target, name) => {
            // Not a promise (an async function returns the builder as it is)
            if (name === 'then') return undefined;
            if (name === 'execute') return async () => ({ affected: 1 });
            if (name === 'getRawOne') return async () => ({ vector: '[0.5,0.5]' });
            if (name === 'getRawAndEntities') return async () => ({ entities: rows, raw: [{ tenshi_distance: 0.1 }] });
            return (...args: any[]) => { calls.push([String(name), args[0]]); return builder; };
        },
    });
    const metadata = {
        name: 'Note',
        columns: [],
        relations: [],
        findColumnWithPropertyName: (name: string) => ({ propertyName: name, databaseName: name, type: name === 'embedding' ? 'vector' : 'varchar', length: name === 'embedding' ? 2 : 100 }),
    };
    const manager: any = {
        connection: { getMetadata: () => metadata, options: { type: 'mariadb' }, driver: { escape: (name: string) => `\`${name}\`` } },
        getRepository: () => ({ createQueryBuilder: () => builder }),
        findOne: async (_target: any, options: any) => { calls.push(['findOne', options.where]); return rows[0] ?? null; },
        find: async (_target: any, options: any) => { calls.push(['find', options.where]); return rows; },
        count: async (_target: any, options: any) => { calls.push(['count', options.where]); return rows.length; },
        save: async (_target: any, entity: any) => { calls.push(['save', entity]); return entity; },
        update: async (_target: any, id: any, data: any) => { calls.push(['update', data]); return { affected: 1 }; },
        delete: async (_target: any, where: any) => { calls.push(['delete', where]); return { affected: 1 }; },
    };
    return { manager, calls };
}

/** A GenericRepository of [target] on the fake manager (no database). */
function repositoryOn(target: Function, manager: any): GenericRepository {
    const base = Object.create(GenericRepository.prototype);
    Object.assign(base, { entityTarget: target, boundManager: null });
    return base.withManager(manager);
}

describe('GenericRepository and the tenant entities', () => {
    it('multi-tenant: every generic method keeps to the organization of the context; the body never chooses it', async () => {
        setTenancyModeForTests('multi');
        const { manager, calls } = fakeManager();
        const notes = repositoryOn(Note, manager);
        const last = (name: string) => [...calls].reverse().find(call => call[0] === name)?.[1];

        await runWithTenant(ORG, async () => {
            expect((await notes.add({ title: 'x', tenant_id: 'other' })).tenant_id).toBe(ORG);
            expect((await notes.add([{ title: 'y' }, { title: 'z', tenant_id: 'other' }])).map((n: any) => n.tenant_id)).toEqual([ORG, ORG]);
            expect(await notes.add(null)).toBeNull();
            await notes.findAll(true, { where: { title: 'x' } });
            expect(last('find')).toEqual({ title: 'x', is_deleted: 0, tenant_id: ORG });
            await notes.count(false, null);
            expect(last('count')).toEqual({ tenant_id: ORG });
            await notes.findById(1, false);
            expect(last('findOne')).toEqual({ id: 1, tenant_id: ORG });
            await notes.findByCode('c', true);
            expect(last('findOne')).toEqual({ code: 'c', is_deleted: 0, tenant_id: ORG });
            await notes.findByOptions(false, true, { where: [{ title: 'a' }, { title: 'b' }] });
            expect(last('find')).toEqual([{ title: 'a', tenant_id: ORG }, { title: 'b', tenant_id: ORG }]);
            await notes.findByOptions(false, false, null);
            expect(last('findOne')).toEqual({ tenant_id: ORG });

            await notes.update(1, { title: 'new', tenant_id: 'other' }, true);
            expect(last('update')).toEqual({ title: 'new' });
            await notes.remove(1, { where: [] } as any);
            expect(calls.filter(call => call[0] === 'findOne').pop()![1]).toEqual({ id: 1, tenant_id: ORG });
            await notes.logicalRemove(1);
            await notes.removeByOptions({ where: { title: 'old' } });
            expect(last('delete')).toEqual({ title: 'old', tenant_id: ORG });

            await notes.findNearest({ column: 'embedding', vector: [1, 0], filters: { title: 'n' } });
            expect(calls.find(call => call[0] === 'where' && call[1]?.tenant_id)?.[1]).toEqual({ title: 'n', tenant_id: ORG });
            await notes.setVector(1, 'embedding', [1, 0]);
            expect(await notes.getVector(1, 'embedding')).toEqual([0.5, 0.5]);
            expect(calls.filter(call => call[0] === 'andWhere' && call[1]?.tenant_id === ORG)).toHaveLength(2);
            expect(() => notes.createQueryBuilder('n')).toThrow(/createQueryBuilder/);
            expect(notes.tenantWhere()).toEqual({ tenant_id: ORG });
        });

        // No organization: refused before any query
        const before = calls.length;
        await expect(notes.findAll(false)).rejects.toBeInstanceOf(TenantRequiredError);
        await expect(notes.update(1, { title: 'x' }, false)).rejects.toBeInstanceOf(TenantRequiredError);
        expect(calls.length).toBe(before);

        // withoutTenant: every organization, and a new row keeps the organization it was given
        await withoutTenant('unit test', async () => {
            await notes.findAll(false, { where: { title: 'x' } });
            expect(last('find')).toEqual({ title: 'x' });
            expect((await notes.add({ title: 'x', tenant_id: 'given' })).tenant_id).toBe('given');
        });

        // A shared entity never needs an organization
        const shared = repositoryOn(Shared, manager);
        await shared.findAll(false, { where: { id: 1 } });
        expect(last('find')).toEqual({ id: 1 });
        expect(shared.createQueryBuilder('s')).toBeTruthy();
    });

    it('single mode: nothing changes', async () => {
        const { manager, calls } = fakeManager();
        const notes = repositoryOn(Note, manager);
        await notes.findAll(false, { where: { title: 'x' } });
        expect(calls.pop()).toEqual(['find', { title: 'x' }]);
        expect((await notes.add({ title: 'x', tenant_id: 'mine' })).tenant_id).toBe('mine');
        expect(notes.tenantWhere()).toBeNull();
        expect(notes.createQueryBuilder('n')).toBeTruthy();
    });
});

describe('which roles can be given (giving a role is giving its permissions)', () => {
    const actor = (level: number, superAdmin = false) => ({ userId: 'actor', roleCode: 'ACTOR', level, isSuperAdmin: superAdmin });
    const role = (permissions: Array<[string, 'own' | 'all']>, isOrgAssignable = true) => ({
        id: 1, code: 'GIVEN', name: 'Given', description: null, level: 10, systemKey: null, isPublic: false, isDefault: false,
        isOrgAssignable, permissions: new Map(permissions),
    });

    it('nobody gives a role with a permission it lacks, nor with a wider scope; the super admin gives any', () => {
        const held = new Map<string, 'own' | 'all'>([['note.read', 'all'], ['note.edit', 'own']]);
        expect(() => assertCanAssignRole(actor(70), 'other', 0, role([['note.read', 'all'], ['note.edit', 'own']]), held)).not.toThrow();
        expect(() => assertCanAssignRole(actor(70), 'other', 0, role([['user.get_all', 'all']]), held))
            .toThrow(expect.objectContaining({ code: 'permission_not_held' }));
        expect(() => assertCanAssignRole(actor(70), 'other', 0, role([['note.edit', 'all']]), held))
            .toThrow(expect.objectContaining({ code: 'scope_not_held' }));
        // Without the permissions of the actor: only a role without permissions (fail closed)
        expect(() => assertCanAssignRole(actor(70), 'other', 0, role([['note.read', 'all']]))).toThrow(/note\.read/);
        expect(() => assertHoldsPermissionsOf(actor(100, true), role([['user.get_all', 'all']]), new Map())).not.toThrow();
    });

    it('inside an organization only the roles marked is_org_assignable; the super admin gives any', async () => {
        expect(() => assertCanGiveInOrganization(actor(70), role([], false))).toThrow(expect.objectContaining({ code: 'not_assignable' }));
        expect(() => assertCanGiveInOrganization(actor(70), role([], true))).not.toThrow();
        expect(() => assertCanGiveInOrganization(actor(100, true), role([], false))).not.toThrow();
        // The client role is the one an organization gives
        expect((await getPermissionService().roleOf('CUSTOMER'))?.isOrgAssignable).toBe(true);
        expect((await permissionsHeldBy({ ...actor(10), roleCode: 'CUSTOMER' })).size).toBeGreaterThan(0);
        expect(roleToResponse(role([], false), 'en').is_org_assignable).toBe(false);
        expect(parseRoleInput({ is_org_assignable: true }, false)).toEqual({ is_org_assignable: true });
        expect(() => parseRoleInput({ is_org_assignable: 'yes' }, false)).toThrow(/is_org_assignable/);
    });
});

describe('the roles admin and owner keep every permission of the client role', () => {
    const context = { actorId: 'root', actorRole: SUPER, ipAddress: null, requestId: null };
    const root = { userId: 'root', roleCode: SUPER, level: 100, isSuperAdmin: true };
    const serviceFor = (clientPermissions: Array<[string, 'own' | 'all']> | null) => {
        const roles: any = {
            findByCodeOrNull: async (code: string) => ({ id: 2, code, level: 80, system_key: 'admin' }),
            grantsOf: async () => new Map([['note.read', 'all']]),
        };
        const permissions: any = {
            permissionsOf: async () => [],
            catalog: async () => [{ key: 'note.read', module: 'm', description: null, scoped: true }, { key: 'note.edit', module: 'm', description: null, scoped: true }],
            roles: async () => (clientPermissions === null ? [] : [{ systemKey: 'client', permissions: new Map(clientPermissions) }]),
            roleOf: async (code: string) => ({ code }),
        };
        return new RoleService(roles, {} as any, permissions);
    };

    it('their permissions cannot lose one of the client role, nor narrow its scope', async () => {
        await expect(serviceFor([['note.read', 'all'], ['note.edit', 'all']]).setPermissions(root, 'admin', [{ key: 'note.read', scope: 'all' }], context))
            .rejects.toEqual(expect.objectContaining({ code: 'system_role' }));
        await expect(serviceFor([['note.read', 'all']]).setPermissions(root, 'admin', [{ key: 'note.read', scope: 'own' }], context))
            .rejects.toThrow(/client role/);
        // Nothing changes (the same grants): no transaction, the role as it is
        expect(await serviceFor([['note.read', 'own']]).setPermissions(root, 'admin', [{ key: 'note.read', scope: 'all' }], context)).toEqual({ code: 'admin' });
        expect(await serviceFor(null).setPermissions(root, 'admin', [{ key: 'note.read', scope: 'all' }], context)).toEqual({ code: 'admin' });
    });
});

describe('the templates a company may edit (org_editable, spec 110)', () => {
    const context = { actorId: 'root', actorRole: SUPER, ipAddress: null, requestId: null };
    const root = { userId: 'root', roleCode: SUPER, level: 100, isSuperAdmin: true };
    const admin = { userId: 'a1', roleCode: 'ADMIN', level: 80, isSuperAdmin: false };
    const rows: Record<string, any> = {
        org_owner: { id: 5, code: 'org_owner', level: 70, system_key: 'owner', is_public: 0, is_default: 0, is_org_assignable: 1, org_editable: 0 },
        staff: { id: 6, code: 'staff', level: 60, system_key: null, is_public: 0, is_default: 0, is_org_assignable: 1, org_editable: 0 },
    };
    const service = new RoleService({ findByCodeOrNull: async (code: string) => rows[code] ?? null } as any, {} as any,
        { roleOf: async (code: string) => ({ code }) } as any);

    it('the owner role is never a template a company edits: its owners always hold everything of the company', async () => {
        await expect(service.updateRole(root, 'org_owner', { org_editable: true }, context))
            .rejects.toEqual(expect.objectContaining({ code: 'system_role' }));
        // Saying what it already is changes nothing (no transaction)
        expect(await service.updateRole(root, 'org_owner', { org_editable: false }, context)).toEqual({ code: 'org_owner' });
    });

    it('only the super admin marks which templates a company may give or edit', async () => {
        await expect(service.updateRole(admin, 'staff', { org_editable: true }, context))
            .rejects.toEqual(expect.objectContaining({ code: 'forbidden_level' }));
        await expect(service.updateRole(admin, 'staff', { is_org_assignable: false }, context))
            .rejects.toEqual(expect.objectContaining({ code: 'forbidden_level' }));
    });

    it('a role that does not exist is not_found for every change', async () => {
        await expect(service.updateRole(root, 'ghost', { name: 'x' }, context)).rejects.toEqual(expect.objectContaining({ code: 'not_found' }));
        await expect(service.deleteRole(root, 'ghost', context)).rejects.toEqual(expect.objectContaining({ code: 'not_found' }));
        await expect(service.setPermissions(root, 'ghost', [], context)).rejects.toEqual(expect.objectContaining({ code: 'not_found' }));
    });
});

describe('the last owner of an organization (rule 5)', () => {
    /** A fake manager whose queries answer [answers] in order. */
    const managerAnswering = (...answers: any[][]) => {
        const queries: string[] = [];
        return { queries, manager: { query: async (sql: string) => { queries.push(sql); return answers.shift() ?? []; } } as any };
    };

    it('refuses to leave an organization without an active owner, and only checks when the owner stops being one', async () => {
        expect(ownerRoleCode()).toBe(config.TENANCY.OWNER_ROLE);
        const untouched = managerAnswering();
        await assertKeepsAnActiveOwner(untouched.manager, ORG, 'u1', { roleCode: config.TENANCY.OWNER_ROLE });
        await assertKeepsAnActiveOwner(untouched.manager, ORG, 'u1', {});
        expect(untouched.queries).toEqual([]);

        const last = managerAnswering([{ user_id: 'U1' }]);
        await expect(assertKeepsAnActiveOwner(last.manager, ORG, 'u1', { active: false })).rejects.toEqual(expect.objectContaining({ code: 'last_owner' }));
        expect(last.queries[0]).toMatch(/FOR UPDATE/);
        await assertKeepsAnActiveOwner(managerAnswering([{ user_id: 'u1' }, { user_id: 'u2' }]).manager, ORG, 'u1', { roleCode: 'CUSTOMER' });
        await assertKeepsAnActiveOwner(managerAnswering([{ user_id: 'u2' }]).manager, ORG, 'u1', { active: false });

        const owned = managerAnswering([{ organization_id: ORG }], [{ user_id: 'u1' }]);
        await expect(assertKeepsOrganizationOwners(owned.manager, 'u1')).rejects.toBeInstanceOf(RoleRuleError);

        // The guard of the super admin checks the organizations too, in multi-tenant mode only
        const single = managerAnswering([{ id: 'u9' }]);
        await assertKeepsAnActiveSuperAdmin(single.manager, 'u1', { active: false });
        expect(single.queries).toHaveLength(1);
        setTenancyModeForTests('multi');
        const multi = managerAnswering([], [{ id: 'u9' }]);
        await assertKeepsAnActiveSuperAdmin(multi.manager, 'u1', { active: false });
        expect(multi.queries[0]).toMatch(/organization_members/);
    });
});

describe('the answers and the bodies of the routes of the organizations', () => {
    it('a query without an organization answers 403 TENANT_REQUIRED, never 500', async () => {
        const res = fakeResponse();
        await new HttpAction(res).generalError(new TenantRequiredError('Note'));
        expect(res.statusCode).toBe(403);
        const db = fakeResponse();
        await new HttpAction(db).databaseError(new TenantRequiredError('Note'));
        expect(db.statusCode).toBe(403);
        expect(db.body.info).toMatch(/organization/);
    });

    it('the rules of the organizations become their status', async () => {
        const status = async (error: unknown) => {
            const res = fakeResponse();
            await answerRuleError(new HttpAction(res), error, ORGANIZATION_RULES);
            return res.statusCode;
        };
        expect(await status(new OrganizationRuleError('invalid', 'x'))).toBe(400);
        expect(await status(new OrganizationRuleError('not_found', 'x'))).toBe(404);
        expect(await status(new OrganizationRuleError('not_member', 'x'))).toBe(403);
        expect(await status(new OrganizationRuleError('invitation_email', 'x'))).toBe(403);
        expect(await status(new OrganizationRuleError('invitation_used', 'x'))).toBe(409);
        expect(await status(new TenantRequiredError('Note'))).toBe(403);
        expect(await status(new RoleRuleError('last_owner', 'x'))).toBe(409);
        expect(await answerRuleError(new HttpAction(fakeResponse()), new Error('other'), ORGANIZATION_RULES)).toBeNull();
        expect(() => activeOrganizationOf({ id: 'u', email: 'e', role: 'r' }, 'Organization')).toThrow(TenantRequiredError);
        expect(activeOrganizationOf({ id: 'u', email: 'e', role: 'r', org: ORG }, 'Organization')).toBe(ORG);
    });

    it('the bodies say what to fix', () => {
        expect(parseOrganizationName('  Ejemplo S.A. ')).toBe('Ejemplo S.A.');
        expect(() => parseOrganizationName('x'.repeat(151))).toThrow(/name/);
        expect(() => parseOrganizationName(7)).toThrow(/name/);

        expect(parseNewMember({ user_id: ORG.toUpperCase(), role_code: ' CUSTOMER ' })).toEqual({ userId: ORG, email: null, roleCode: 'CUSTOMER' });
        expect(parseNewMember({ email: ' Ana@Example.COM ' })).toEqual({ userId: null, email: 'ana@example.com', roleCode: null });
        expect(() => parseNewMember({ user_id: 'nope' })).toThrow(/user_id/);
        expect(() => parseNewMember({ email: 'nope' })).toThrow(/email/);
        expect(() => parseNewMember({ email: 'a@b.co', role_code: 'bad code!' })).toThrow(/role_code/);

        expect(parseMemberChange({ status: 'suspended' })).toEqual({ roleCode: null, status: 'suspended' });
        expect(parseMemberChange({ role_code: 'CUSTOMER' })).toEqual({ roleCode: 'CUSTOMER', status: null });
        expect(() => parseMemberChange({ status: 'removed' })).toThrow(/status/);
        expect(() => parseMemberChange({})).toThrow(/role_code, status/);

        expect(parseInvitation({ email: 'ANA@example.com', role_code: null })).toEqual({ email: 'ana@example.com', roleCode: null, sendEmail: true });
        expect(parseInvitation({ email: 'ana@example.com', send_email: false }).sendEmail).toBe(false);
        expect(() => parseInvitation({ email: 'ana@example.com', send_email: 'no' })).toThrow(/send_email/);
        expect(parseInvitationResend(undefined)).toEqual({ sendEmail: true });
        expect(parseInvitationResend({ send_email: false })).toEqual({ sendEmail: false });
        expect(invitationIdParam(fakeRequest({ params: { id: '7' } as any }))).toBe(7);
        expect(() => invitationIdParam(fakeRequest({ params: { id: 'x' } as any }))).toThrow(/invitation/);
        const state = (status: string, hours: number) => invitationState({ status, expires_at: new Date(Date.now() + hours * 3_600_000) });
        expect([state('pending', 1), state('pending', -1), state('accepted', -1), state('revoked', 1)]).toEqual(['pending', 'expired', 'accepted', 'canceled']);
        expect([canResendInvitation('pending'), canResendInvitation('expired'), canResendInvitation('accepted'), canResendInvitation('canceled')]).toEqual([true, true, false, false]);
        expect(parseInvitationToken({ token: ` ${'t'.repeat(43)} ` })).toBe('t'.repeat(43));
        expect(() => parseInvitationToken({ token: 5 })).toThrow(/token/);

        expect(parseSwitchTarget({ organization_id: null })).toBeNull();
        expect(parseSwitchTarget({ organization_id: ORG })).toBe(ORG);
        expect(() => parseSwitchTarget({})).toThrow(/organization_id/);
        expect(() => parseSwitchTarget(null)).toThrow(/organization_id/);

        expect(rowIdOf(fakeRequest({ query: { id: '12' } as any }))).toBe(12);
        expect(() => rowIdOf(fakeRequest({ query: { id: '0' } as any }))).toThrow(/\?id=/);
        expect(organizationIdOf(fakeRequest({ query: { id: ORG } as any }))).toBe(ORG);
        expect(() => organizationIdOf(fakeRequest())).toThrow(/\?id=/);
    });

    it('the DTOs never take the organization from the body nor answer the token hash', () => {
        const req = fakeRequest({ body: { name: ' A ', organization_id: 'x', user_id: 'u', email: 'e', role_code: 'r', status: 's', token: 't', token_hash: 'h' } as any });
        expect(new OrganizationDTO(req).entityFromPutBody().name).toBe('A');
        expect(new OrganizationDTO(fakeRequest({ body: { name: 5 } as any })).entityFromPostBody().name).toBe(5);
        expect(new OrganizationDTO(req).entitiesToResponse(null)).toEqual([]);
        expect(new OrganizationMemberDTO(req).entityFromPostBody()).toEqual({ user_id: 'u', email: 'e', role_code: 'r' });
        expect(new OrganizationMemberDTO(req).entityFromPutBody()).toEqual({ role_code: 'r', status: 's' });
        expect(new OrganizationMemberDTO(fakeRequest({ body: undefined as any })).entitiesToResponse(null)).toEqual([]);
        expect(new OrganizationMemberDTO(fakeRequest({ body: undefined as any })).entityFromPutBody()).toEqual({ role_code: undefined, status: undefined });
        const invitations = new OrganizationInvitationDTO(req);
        expect(invitations.entityFromPostBody()).toEqual({ email: 'e', role_code: 'r', send_email: undefined });
        expect(invitations.entityFromPutBody()).toEqual({ token: 't' });
        expect(invitations.entitiesToResponse([{ id: 1, token_hash: 'h' } as any])[0].token_hash).toBeUndefined();
        expect(invitations.entitiesToResponse(null)).toEqual([]);
        expect(new OrganizationInvitationDTO(fakeRequest({ body: undefined as any })).entityFromPostBody()).toEqual({ email: undefined, role_code: undefined, send_email: undefined });
        const listed = OrganizationService.toResponse({ id: ORG, roleCode: 'r', name: 'n', lastUsedAt: null, status: 'active', suspendedReason: null,
                                                       agencyLink: { parent_id: 'the-agency', transferred_at: null }, onHold: false }, null, 'Reader');
        expect(listed.current).toBe(false);
        // The agency of a workspace is for the rules of the server: the answer never carries it
        expect(JSON.stringify(listed)).not.toContain('the-agency');
        expect(listed).toEqual(expect.objectContaining({ role_code: 'r', role_name: 'Reader' }));
    });

    it('an organization is never created without the owner role (the seed of the multi-tenant mode makes it)', async () => {
        const service = new OrganizationService({} as any, {} as any, {} as any, {} as any);
        await expect(service.create('u1', 'Ejemplo', { actorId: 'u1', actorRole: null, ipAddress: null, requestId: null }, 'client'))
            .rejects.toThrow(/owner role/);
    });

    it('every event of the organizations is a security event with its own audit entry', async () => {
        for (const action of ['organization.created', 'organization.member_removed', 'organization.switched', 'tenant.bypassed']) {
            expect(isSecurityAction(action)).toBe(true);
        }
        const handlers = new Map<string, (event: any) => Promise<void>>();
        registerAuditSubscribers({ on: ((name: string, handler: any) => handlers.set(name, handler)) as any });
        const context = { actorId: 'u1', actorRole: 'r', ipAddress: null, requestId: null };
        const recorded = jest.spyOn(require('@TenshiJS/audit/AuditRecorder'), 'recordAudit').mockResolvedValue(undefined as never);
        for (const [name, event] of Object.entries({
            'organization.created': { organizationId: ORG, name: 'n', ownerId: 'u1' },
            'organization.updated': { organizationId: ORG, changes: {} },
            'organization.closed': { organizationId: ORG, sessionsEnded: 1 },
            'organization.closing_scheduled': { organizationId: ORG, closesAt: 'x', recurringStopped: true },
            'organization.closing_canceled': { organizationId: ORG, subscriptionResumed: false },
            'organization.member_added': { organizationId: ORG, userId: 'u', roleCode: 'r', via: 'direct' },
            'organization.member_changed': { organizationId: ORG, userId: 'u', changes: {} },
            'organization.member_removed': { organizationId: ORG, userId: 'u' },
            'organization.ownership_transferred': { organizationId: ORG, fromUserId: 'u', toUserId: 'v' },
            'organization.invitation_created': { organizationId: ORG, invitationId: 1, roleCode: 'r', expiresAt: 'x' },
            'organization.invitation_resent': { organizationId: ORG, invitationId: 1, expiresAt: 'x', resendCount: 1, sendEmail: true },
            'organization.invitation_accepted': { organizationId: ORG, invitationId: 1, userId: 'u' },
            'organization.invitation_revoked': { organizationId: ORG, invitationId: 1 },
            'organization.switched': { userId: 'u', from: null, to: ORG, platformAdmin: false },
            'tenant.bypassed': { reason: 'r', organizationId: ORG },
        })) {
            expect(handlers.has(name)).toBe(true);
            await handlers.get(name)!({ ...event, context });
            expect(recorded).toHaveBeenLastCalledWith(expect.objectContaining({ action: name, context }));
        }
        expect(recorded.mock.calls.filter(([entry]: any[]) => entry.entity === 'Organization')).toHaveLength(14);
        recorded.mockRestore();
    });
});

describe('the effective role of a company (roles per company)', () => {
    const role = (code: string, level: number, extra: object = {}) => ({ code, level, name: code, permissions: new Map(), ...extra }) as any;

    it('the switch on gives the company version; off, the template (a copy goes back to its template, an own role to the member role)', async () => {
        const service = getPermissionService();
        const tenancy = config.TENANCY;
        const saved = { custom: tenancy.ORG_CUSTOM_ROLES, member: tenancy.MEMBER_ROLE };
        const templates = new Map([['staff', role('staff', 60)], ['team', role('team', 10)]]);
        const own = new Map([
            ['staff', role('staff', 60, { organizationId: ORG, basedOn: 'staff' })],
            ['mine', role('mine', 30, { organizationId: ORG, basedOn: null })],
            ['lost', role('lost', 30, { organizationId: ORG, basedOn: 'gone' })],
        ]);
        const current = jest.spyOn(service as any, 'current').mockResolvedValue({ roles: templates });
        const companyRoles = jest.spyOn(service as any, 'companyRoles').mockResolvedValue(own);
        try {
            tenancy.MEMBER_ROLE = 'team';
            setTenancyModeForTests('multi');
            // Without code, without a company or in single mode: nothing / the template
            expect(await service.effectiveRole('', ORG)).toBeNull();
            expect(await service.effectiveRole(undefined, ORG)).toBeNull();
            expect((await service.effectiveRole('staff', ''))?.code).toBe('staff');
            expect(await service.effectiveRole('nothing', ORG)).toBeNull();

            tenancy.ORG_CUSTOM_ROLES = true;
            expect(await service.effectiveRole('staff', ORG)).toBe(own.get('staff'));
            expect(await service.effectiveRole('mine', ORG)).toBe(own.get('mine'));
            expect(await service.effectiveRole('team', ORG)).toBe(templates.get('team'));

            tenancy.ORG_CUSTOM_ROLES = false;
            expect(await service.effectiveRole('staff', ORG)).toBe(templates.get('staff'));
            expect(await service.effectiveRole('mine', ORG)).toBe(templates.get('team'));
            expect(await service.effectiveRole('lost', ORG)).toBe(templates.get('team'));
            tenancy.MEMBER_ROLE = 'not-a-role';
            expect(await service.effectiveRole('mine', ORG)).toBeNull();

            setTenancyModeForTests('single');
            expect(await service.effectiveRole('staff', ORG)).toBe(templates.get('staff'));
        } finally {
            tenancy.ORG_CUSTOM_ROLES = saved.custom;
            tenancy.MEMBER_ROLE = saved.member;
            current.mockRestore();
            companyRoles.mockRestore();
        }
    });
it("the roles of a company are sorted by level then code, and one company or all of them can be forgotten", async () => {
        const service = getPermissionService();
        const roles = new Map([["b", role("b", 30)], ["a", role("a", 30)], ["top", role("top", 50)], ["low", role("low", 20)]]);
        const companyRoles = jest.spyOn(service as any, "companyRoles").mockResolvedValue(roles);
        try {
            expect((await service.organizationRoles(ORG)).map(item => item.code)).toEqual(["top", "a", "b", "low"]);
        } finally {
            companyRoles.mockRestore();
        }
        const cache = (service as any).organizations as Map<string, unknown>;
        cache.set(ORG, {});
        cache.set("other", {});
        service.invalidateOrganization(ORG);
        expect([...cache.keys()]).toEqual(["other"]);
        service.invalidateOrganization();
        expect(cache.size).toBe(0);
    });
});

