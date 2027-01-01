/**
 * The context of a session (GET /me/context) when the data is partial: a token without some claims, an account that is
 * gone, a role that no longer exists, the module preferences off or preferences of the wrong type. The answer must always
 * be complete (the web builds its menu from it) and must never invent a permission or a company.
 */
const state = {
    multi: true,
    preferencesOn: true,
    preferences: {} as Record<string, unknown>,
    account: null as Record<string, unknown> | null,
    role: null as Record<string, unknown> | null,
    denied: null as string | null,
    deniedCalls: [] as Array<[string, string]>,
    summary: { name: 'Bakery', closesAt: null } as { name: string; closesAt: Date | null } | null,
    roleCalls: [] as Array<[string, string | null]>,
    pending: 0,
    pendingCalls: [] as Array<Record<string, unknown>>,
    billingOn: true,
    planIntent: null as Record<string, unknown> | null,
    planIntentCalls: [] as string[],
    consents: [] as Array<Record<string, unknown>>,
    consentCalls: [] as string[],
};

jest.mock('@TenshiJS/rbac/PermissionService', () => ({
    getPermissionService: () => ({
        roleOf: async (code: string, organizationId: string | null) => { state.roleCalls.push([code, organizationId]); return state.role; },
        permissionsOf: async () => state.role === null ? [] : [{ key: 'organization.member_read', scope: 'all' }, { key: 'ui.members', scope: 'all' }],
        levelOf: async () => (state.role === null ? 0 : Number(state.role.level)),
    }),
}));
jest.mock('@TenshiJS/modules/ModuleRegistry', () => ({
    moduleRegistry: {
        list: () => [{ name: 'preferences' }, { name: 'billing' }, { name: 'audit' }],
        isActive: (name: string) => name === 'audit' || (name === 'preferences' && state.preferencesOn) || (name === 'billing' && state.billingOn),
    },
}));
jest.mock('@TenshiJS/billing/PlanIntent', () => ({
    PlanIntentService: class { async ofSession(userId: string, ownerId: string) { state.planIntentCalls.push(userId, ownerId); return state.planIntent; } },
}));
jest.mock('@TenshiJS/builtin/privacy/repositories/ConsentRepository', () => ({
    __esModule: true,
    default: class { async activeForUser(userId: string) { state.consentCalls.push(userId); return state.consents; } },
}));
jest.mock('@TenshiJS/tenancy/Tenancy', () => ({ isMultiTenant: () => state.multi }));
jest.mock('@TenshiJS/tenancy/Memberships', () => ({ organizationSummaryOf: async () => state.summary }));
jest.mock('@TenshiJS/builtin/organization/services/OrganizationCreation', () => ({
    creationDeniedFor: async (userId: string, platformRole: string) => { state.deniedCalls.push([userId, platformRole]); return state.denied; },
}));
jest.mock('@TenshiJS/builtin/organization/services/PendingInvitations', () => ({
    pendingInvitationCount: async (user: Record<string, unknown>) => { state.pendingCalls.push(user); return state.pending; },
}));
jest.mock('@TenshiJS/builtin/user/repositories/UserRepository', () => ({ __esModule: true, default: class {} }));
jest.mock('@TenshiJS/preferences/PreferenceService', () => ({ PreferenceService: class {} }));

import ConfigManager from '@TenshiJS/config/ConfigManager';
import { ContextService } from '@TenshiJS/builtin/role/services/ContextService';

const users = { findById: async () => state.account } as any;
const preferences = { getAll: async () => state.preferences } as any;
const service = new ContextService(users, preferences);
const config = ConfigManager.getInstance().getConfig();

describe('ContextService: the context of a session with partial data', () => {
    beforeEach(() => {
        Object.assign(state, {
            multi: true, preferencesOn: true, preferences: {}, account: null, role: null, denied: null, deniedCalls: [], roleCalls: [],
            summary: { name: 'Bakery', closesAt: null }, pending: 0, pendingCalls: [],
            billingOn: true, planIntent: null, planIntentCalls: [], consents: [], consentCalls: [],
        });
    });

    it('the plan chosen before paying comes only with the module billing on; the consents missing are the required ones not accepted at their version', async () => {
        const required = config.PRIVACY.REQUIRED_CONSENTS;
        const original = [...required];
        try {
            required.splice(0, required.length, { type: 'terms', version: '2026-02' }, { type: 'privacy', version: '2026-01' });
            state.planIntent = { plan_code: 'pro', price_id: 3, plan_name: 'Pro', created_at: '2026-12-07T10:00:00.000Z' };
            state.consents = [
                // terms accepted only at an older version: missing; privacy accepted at the current one: not missing
                { id: 1, type: 'terms', version: '2026-01', granted_at: '2026-11-01T00:00:00.000Z', revoked_at: null },
                { id: 2, type: 'privacy', version: '2026-01', granted_at: '2026-11-01T00:00:00.000Z', revoked_at: null },
            ];
            const context = await service.contextOf({ id: 'u-1', role: 'client' } as any);
            expect(context.plan_intent).toEqual(state.planIntent);
            // The person of the session chooses and pays: it is in no company
            expect(state.planIntentCalls).toEqual(['u-1', 'u-1']);
            expect(context.consents_missing).toEqual([{ type: 'terms', version: '2026-02' }]);
            expect(state.consentCalls).toEqual(['u-1']);

            // Billing off: no plan intent and no query for it
            state.billingOn = false;
            state.planIntentCalls = [];
            const off = await service.contextOf({ id: 'u-1', role: 'client' } as any);
            expect(off.plan_intent).toBeNull();
            expect(state.planIntentCalls).toEqual([]);

            // Nothing required: no consents missing and no query of the consents
            required.splice(0, required.length);
            state.consentCalls = [];
            const none = await service.contextOf({ id: 'u-1', role: 'client' } as any);
            expect(none.consents_missing).toEqual([]);
            expect(state.consentCalls).toEqual([]);
        } finally {
            required.splice(0, required.length, ...original);
        }
    });

    it('a token without role, organization or e-mail, and an account that is gone: empty values, never a guess', async () => {
        const context = await service.contextOf({ id: 7 } as any);
        expect(context.user).toEqual({ id: '7', email: '', name: '' });
        expect(context.role).toEqual({ code: '', name: null, level: 0, system_key: null, description: null });
        expect(context.organization).toBeNull();
        expect(context.permissions).toEqual([]);
        expect(context.ui).toEqual([]);
        // The permission check of the company creation reads the role of the platform; with none, an empty one
        expect(state.deniedCalls).toEqual([['7', '']]);
        expect(context.can_create_organization).toBe(true);
    });

    it('an empty organization claim is no organization; the e-mail of the token stands in for a missing account', async () => {
        const context = await service.contextOf({ id: '8', role: 'client', org: '', email: 'ana@example.com' } as any);
        expect(context.organization).toBeNull();
        expect(state.roleCalls).toEqual([['client', null]]);
        expect(context.user.email).toBe('ana@example.com');
    });

    it('inside a company: the role there is the membership one; without org_role the code of the token stands in', async () => {
        state.role = { name: 'Support', level: 30, systemKey: null };
        state.account = { email: 'ana@example.com', first_name: ' Ana ', last_name: '' };
        const context = await service.contextOf({ id: '9', role: 'support', org: 'org-1', platform_role: 'client' } as any);
        expect(context.organization).toEqual({ id: 'org-1', name: 'Bakery', role: 'support', closes_at: null, kind: 'standard' });
        expect(state.roleCalls).toEqual([['support', 'org-1']]);
        expect(context.role).toEqual({ code: 'support', name: 'Support', level: 30, system_key: null, description: null });
        expect(context.user.name).toBe('Ana');
        // ui.* keys go to "ui", the rest to "permissions"
        expect(context.permissions).toEqual([{ key: 'organization.member_read', scope: 'all' }]);
        expect(context.ui).toEqual(['ui.members']);
        // The platform role (not the role in the company) decides whether the account may create a company
        expect(state.deniedCalls).toEqual([['9', 'client']]);
    });

    it('a company may not be created when the rules say so, and never in single mode; the context says why with the code of the API', async () => {
        const deniedWith = async (denied: string | null) => {
            state.denied = denied;
            const context = await service.contextOf({ id: '1', role: 'client' } as any);
            return [context.can_create_organization, context.create_organization_denied];
        };
        expect(await deniedWith('limit')).toEqual([false, 'organization_limit']);
        expect(await deniedWith('disabled')).toEqual([false, 'creation_not_allowed']);
        expect(await deniedWith('not_allowed')).toEqual([false, 'creation_not_allowed']);
        expect(await deniedWith(null)).toEqual([true, null]);
        state.multi = false;
        state.deniedCalls = [];
        const single = await service.contextOf({ id: '1', role: 'client' } as any);
        expect(single.can_create_organization).toBe(false);
        expect(single.create_organization_denied).toBe('creation_not_allowed');
        expect(single.tenancy).toBe('single');
        // Single mode has no companies: the rule is not even asked
        expect(state.deniedCalls).toEqual([]);
    });

    it('a company whose closing is scheduled says when it closes; a company that is gone has no name', async () => {
        state.summary = { name: 'Bakery', closesAt: new Date('2026-12-31T23:59:59.000Z') };
        expect((await service.contextOf({ id: '9', role: 'owner', org: 'org-1' } as any)).organization)
            .toEqual({ id: 'org-1', name: 'Bakery', role: 'owner', closes_at: '2026-12-31T23:59:59.000Z', kind: 'standard' });
        state.summary = null;
        expect((await service.contextOf({ id: '9', role: 'owner', org: 'org-1' } as any)).organization)
            .toEqual({ id: 'org-1', name: null, role: 'owner', closes_at: null, kind: 'standard' });
    });

    it('the invitations waiting for the account are counted from the account; none without an account or in single mode', async () => {
        state.account = { email: 'ana@example.com', first_name: 'Ana', verified_at: new Date('2026-12-01T00:00:00.000Z') };
        state.pending = 2;
        const inCompany = await service.contextOf({ id: '9', role: 'owner', org: 'org-1' } as any);
        expect(inCompany.pending_invitations).toBe(2);
        // The count gets the account itself (its email and verified_at decide), with the id of the token
        expect(state.pendingCalls).toEqual([expect.objectContaining({ id: '9', email: 'ana@example.com', verified_at: expect.any(Date) })]);

        state.account = null;
        state.pendingCalls = [];
        expect((await service.contextOf({ id: '9', role: 'owner' } as any)).pending_invitations).toBe(0);
        expect(state.pendingCalls).toEqual([]);

        state.account = { email: 'ana@example.com', verified_at: new Date() };
        state.multi = false;
        expect((await service.contextOf({ id: '9', role: 'client' } as any)).pending_invitations).toBe(0);
        expect(state.pendingCalls).toEqual([]);
    });

    it('preferences: the module off gives the defaults; a value of another type is ignored', async () => {
        // Only preferences and audit in play here: the list of modules on stays short and readable
        state.billingOn = false;
        state.preferencesOn = false;
        state.preferences = { language: 'es', theme: 'dark' };
        const off = await service.contextOf({ id: '1', role: 'client' } as any);
        expect(off.preferences).toEqual({ locale: config.SERVER.DEFAULT_LANGUAGE, theme: 'system' });
        expect(off.modules).toEqual(['audit']);

        state.preferencesOn = true;
        state.preferences = { language: 3, theme: { dark: true } };
        expect((await service.contextOf({ id: '1', role: 'client' } as any)).preferences)
            .toEqual({ locale: config.SERVER.DEFAULT_LANGUAGE, theme: 'system' });
        state.preferences = { language: 'es', theme: 'dark' };
        const on = await service.contextOf({ id: '1', role: 'client' } as any);
        expect(on.preferences).toEqual({ locale: 'es', theme: 'dark' });
        expect(on.modules).toEqual(['audit', 'preferences']);
        expect(on.sessions).toEqual({ max_per_user: config.AUTH.SESSIONS.MAX_PER_USER, on_limit: config.AUTH.SESSIONS.ON_LIMIT });
    });
});
