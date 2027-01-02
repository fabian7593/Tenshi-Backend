import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { loadAppModules } from '@TenshiJS/app/Composition';
import { permissionCatalog, CatalogEntry } from '@TenshiJS/rbac/PermissionCatalog';
import { fullOpenApiDocument } from '../../automation/Contract';
import { pathsTheProjectOpens } from '../support/testConfig';
import { describeWithDb } from '../support/testEnv';

/*
    The audit of who may call what (2.1m, point 4). It walks EVERY route of the application (the OpenAPI document with every module on,
    the same source as .tenshi/map.json) and fails when:
      - a route has no way in: it is not public, it names no permission, it names no role module, and it is not in the list of login-only
        routes with its reason. A new route without a permission makes this test fail: either guard it, or add it to PUBLIC_ROUTES or
        LOGIN_ONLY with the reason; a module of the project says it in its own openRoutes (docs/en/TESTING.md, "Who may call what").
      - a permission of the platform (the plans, the coupons, the subscriptions of everybody...) is given the scope "organization": the
        hole of 2.1k.3, where the admin of a company could give itself a plan.
    The paths a project opened in its own configuration (REQUEST_WITHOUT_JWT) count too: what is open there needs its reason here.
    It needs the database only because building the document opens the application, like the test of the map.
*/

/** The routes of Tenshi that need no JWT, each with the reason (a module of the project says its own: openRoutes of defineModule). Anything else public is a hole. */
const PUBLIC_ROUTES: Record<string, string> = {
    'GET /health': 'liveness probe of the load balancer',
    'GET /ready': 'readiness probe of the load balancer',
    'GET /active_user/{registerToken}': 'the link of the confirmation email: the token is the proof',
    'GET /confirmation_register/{registerToken}': 'the link of the confirmation email: the token is the proof',
    'GET /app/capabilities': 'what the front end needs before the login (what is on, the limits of the form)',
    'POST /auth/2fa/enroll': 'the login in progress: the body carries the one-time challenge token, not a JWT',
    'POST /auth/2fa/enroll/confirm': 'the login in progress: the body carries the one-time challenge token, not a JWT',
    'POST /auth/2fa/verify': 'the login in progress: the body carries the one-time challenge token, not a JWT',
    'POST /auth/login': 'it makes the session',
    'GET /auth/password-policy': 'the register form shows the rules before the account exists',
    'POST /auth/recover_user': 'recovery by email, answers the same for any address',
    'POST /auth/refresh_token': 'the refresh token in the body is the proof',
    'GET /refresh_token/{refreshToken}': 'the refresh token in the path is the proof (1.x route)',
    'POST /auth/register': 'it makes the account',
    'POST /auth/resend_confirmation': 'answers the same for any address',
    'POST /forgot_password': 'answers the same for any address',
    'POST /reset_password/{forgotPassToken}': 'the token of the email is the proof',
    'GET /verify_forgot_password/{forgotPassToken}': 'the token of the email is the proof',
    'GET /auth/oauth/{provider}/start': 'the redirect to the provider, before any session',
    'GET /auth/oauth/{provider}/callback': 'the return of the provider, checked by its state',
    'POST /auth/oauth/exchange': 'the one-time ticket of the callback is the proof',
    'GET /me/email/confirm/{token}': 'the link of the email-change message: the token is the proof',
    'GET /organization/branding/public': 'the brand of a company by slug, for its login page',
    'GET /organization/branding/logo_file/{file}': 'the logo of a company, for its login page',
    'GET /public/branding/by-domain': 'the brand of a company by its custom domain, for its login page',
    'GET /public/tls/allowed': 'the proxy asks whether a custom domain may have an HTTPS certificate; it answers only yes or no',
    'POST /email/resubscribe/{token}': 'the unsubscribe link of an email: the token is the proof',
    'GET /email/unsubscribe/{token}': 'the unsubscribe link of an email: the token is the proof',
    'POST /email/unsubscribe/{token}': 'the unsubscribe link of an email: the token is the proof',
    'POST /email/webhooks/{provider}': 'the callback of the email provider, checked by its signature',
    'GET /Document/signed/{token}': 'the signed link of a file: the signature is the proof',
    'GET /plans': 'the public price list',
    'GET /payments/fake/checkout': 'the fake provider of the sandbox (never on in production)',
    'GET /payments/fake/checkout/3ds': 'the fake provider of the sandbox (never on in production)',
    'GET /payments/fake/checkout/embedded': 'the fake provider of the sandbox (never on in production)',
    'POST /payments/fake/checkout/{payment}/{result}': 'the fake provider of the sandbox (never on in production)',
    'POST /payments/webhooks/{provider}': 'the callback of the payment provider, checked by its signature',
    'GET /docs': 'the documentation of the API (the module openapi decides who sees it)',
    'GET /docs/{file}': 'the documentation of the API (the module openapi decides who sees it)',
    'GET /openapi.json': 'the contract (the module openapi decides who sees it)',
    'GET /mcp': 'the MCP endpoint checks its own credentials (API key or OAuth token) inside',
    'POST /mcp': 'the MCP endpoint checks its own credentials (API key or OAuth token) inside',
    'DELETE /mcp': 'the MCP endpoint checks its own credentials (API key or OAuth token) inside',
    'GET /customer-chat/public/{key}': 'the chat for the visitors of a company website: the public key of the company, its allowed websites and the limits per visitor, address and month',
    'POST /customer-chat/public/{key}/opened': 'the web says on which website the line of a company was opened: noted only with the API key of the web, and always the same answer',
    'GET /customer-chat/public/{key}/messages': 'the chat for the visitors of a company website: the public key of the company, its allowed websites and the limits per visitor, address and month',
    'POST /customer-chat/public/{key}/messages': 'the chat for the visitors of a company website: the public key of the company, its allowed websites and the limits per visitor, address and month',
    'POST /customer-chat/public/{key}/email': 'the chat for the visitors of a company website: the public key of the company, its allowed websites and the limits per visitor, address and month',
    'POST /leads': 'the form of the landing page: only the API key of the web, a trap for robots, a limit per visitor, and always the same answer',
    'POST /public/invitation': 'what the link of an invitation says before the sign-in: the token of the link is the proof, and nobody joins with it',
};

/** The routes any signed-in person may call, each with the reason. Every route under /me/ is the same case. */
const LOGIN_ONLY: Record<string, string> = {
    'GET /udc/options': 'the options a form offers in one of its fields: only a list that a field uses, and only their names',
    'GET /customer-chat': 'in a company the service checks ai.customer_chat (the owner and the admins); without companies each account manages its own chat',
    'PUT /customer-chat': 'in a company the service checks ai.customer_chat (the owner and the admins); without companies each account manages its own chat',
    'POST /customer-chat/key': 'in a company the service checks ai.customer_chat (the owner and the admins); without companies each account manages its own chat',
    'GET /customer-chat/conversations': 'in a company the service checks ai.customer_chat (the owner and the admins); without companies each account manages its own chat',
    'GET /customer-chat/conversations/{id}': 'in a company the service checks ai.customer_chat (the owner and the admins); without companies each account manages its own chat',
    'DELETE /customer-chat/conversations/{id}': 'in a company the service checks ai.customer_chat (the owner and the admins); without companies each account manages its own chat',
    'POST /auth/2fa/confirm': 'the person turns on their own second factor',
    'POST /auth/2fa/disable': 'the person turns off their own second factor',
    'POST /auth/2fa/setup': 'the person starts their own second factor',
    'GET /auth/2fa/status': 'the second factor of the signed-in person',
    'POST /auth/logout': 'ends the own session',
    'POST /auth/logout_all': 'ends the own sessions',
    'DELETE /auth/oauth/{provider}': 'unlinks an identity of the signed-in person',
    'POST /auth/oauth/{provider}/link': 'links an identity to the signed-in person',
    'GET /auth/oauth/identities': 'the identities of the signed-in person',
    'POST /auth/oauth/link/confirm': 'confirms a link of the signed-in person',
    'POST /organization_invitation/accept': 'the invited person accepts: the token of the invitation is the proof, not a role',
    'POST /organization/add': 'anyone makes their own company (the limit of companies applies inside)',
    'GET /organization/get': 'the company of the token',
    'POST /organization/support_session/end': 'ends the own support session',
    'DELETE /privacy/account': 'the person erases their own account',
    'GET /privacy/consents': 'the own consents',
    'POST /privacy/consents': 'the own consents',
    'DELETE /privacy/consents/{type}': 'the own consents',
    'POST /privacy/consents/batch': 'the own consents',
    'GET /privacy/export': 'the export of the own data',
    'GET /features': 'the features of the plan of the person',
    'POST /examples/quota/export':'the sample route of the quotas (the plan limit is the guard)',
    'POST /examples/credits/product-description': 'the sample route of spendCredits (the credits of the own wallet are the guard)',
    'POST /uploads/files': 'the resumable upload (tus): the rows belong to the user and the company of the token',
    'PATCH /uploads/files/{id}': 'the resumable upload (tus): the rows belong to the user and the company of the token',
    'HEAD /uploads/files/{id}': 'the resumable upload (tus): the rows belong to the user and the company of the token',
    'DELETE /uploads/files/{id}': 'the resumable upload (tus): the rows belong to the user and the company of the token',
    'GET /usernotification/mine': 'the bell of the person: only the notifications they received, whatever role a company gives them',
    'GET /usernotification/unread_count': 'the bell of the person: only the notifications they received, whatever role a company gives them',
    'PUT /usernotification/mark_read': 'the bell of the person: only the notifications they received (another one is a 404)',
    'PUT /usernotification/read_all': 'the bell of the person: only the notifications they received, whatever role a company gives them',
};

/**
 * The role modules whose permissions are allowed to have the scope "organization" because the routes only touch rows of the company of
 * the token (the module declares them in tenantEntities). Every other role module that guards a route must be "platform".
 */
const ORGANIZATION_ROLE_MODULES: Record<string, string> = {
    AI: 'runs and conversations of the company (tenantEntities of the module ai)',
    RAG: 'documents of the company (tenantEntities of the module rag)',
    UPLOAD: 'uploads, imports and extractions of the company (tenantEntities of the module uploads)',
};

/**
 * Permissions with the scope "organization" that guard no "role module" route (they are checked by key). Each is a company action: the
 * rows it touches are the ones of the company of the token.
 */
const ORGANIZATION_KEYS: Record<string, string> = {
    'organization.billing': 'the company pays for itself',
    'organization.client_manage': 'an agency manages its client workspaces',
    'organization.client_read': 'an agency reads its client workspaces',
    'organization.client_transfer': 'an agency hands a workspace over',
    'organization.close': 'the owner closes the own company',
    'organization.create': 'anyone makes their own company',
    'organization.invite': 'the company invites people',
    'organization.member_manage': 'the company manages its members',
    'organization.member_read': 'the company reads its members',
    'mcp.organization': 'the company decides whether its people connect their own AI (its own row of mcp_organization_settings)',
    'organization.role_manage': 'the owner manages the roles of the own company',
    'organization.transfer': 'the owner passes the company to another member',
    'organization.update': 'the company edits itself',
    'report.manage': 'the company writes the dashboards its people see',
    'role.get_all': 'lists the roles a person of the company may give',
    'schedule.use': 'a person schedules for themselves, in the company they are in',
    'ui.organizations': 'the screen of the company',
    'webhook.manage': 'the company manages its own webhook destinations (rows of the company: tenantEntities of the module webhooks)',
};

/** Actions on what belongs to the platform or to every company: they must never be "organization" (the hole of 2.1k.3). */
const PLATFORM_ACTIONS = [
    /^plan\./, /^plan_price\./, /^coupon\./, /^subscription\./, /^credit_pack\./, /^ai_credit_rate\./, /^credit_action_price\./, /^credits\./,
    /^user\./, /^role\.(assign|manage)$/, /^payment\./, /^job\./, /^cache\./, /^audit\./, /^log\./,
    /^organization\.(get_all|suspend|support_access)$/, /^embeddings\./, /^session\./, /^send_mail\./,
];

describeWithDb('e2e: who may call what (every route has a way in, no platform action is a company action)', () => {
    const operations: Array<{ key: string; method: string; path: string; access: string }> = [];
    let catalog: CatalogEntry[] = [];
    const publicRoutes: Record<string, string> = { ...PUBLIC_ROUTES };
    const loginOnly: Record<string, string> = { ...LOGIN_ONLY };

    beforeAll(async () => {
        await Database.getInstance();
        loadAppModules();
        catalog = permissionCatalog(moduleRegistry.permissions());
        for (const { openRoutes } of moduleRegistry.list()) {
            Object.assign(publicRoutes, openRoutes?.public);
            Object.assign(loginOnly, openRoutes?.signedIn);
        }
        const open = ConfigManager.getInstance().getConfig().HTTP_REQUEST.REQUEST_WITHOUT_JWT;
        open.push(...pathsTheProjectOpens().filter(path => !open.includes(path)));
        const document = await fullOpenApiDocument();
        for (const [route, byMethod] of Object.entries(document.paths)) {
            for (const [method, operation] of Object.entries(byMethod as Record<string, any>)) {
                const needsLogin = Array.isArray(operation.security) && operation.security.some((scheme: Record<string, unknown>) => 'bearerAuth' in scheme);
                const access = !needsLogin ? 'public'
                    : typeof operation['x-permission'] === 'string' ? operation['x-permission']
                        : typeof operation['x-role-module'] === 'string' ? `role:${operation['x-role-module']}` : 'login';
                operations.push({ key: `${method.toUpperCase()} ${route}`, method: method.toUpperCase(), path: route, access });
            }
        }
    });

    afterAll(async () => { await Database.closeConnection(); });

    it('walks a real list of routes (a broken walk would pass every other test)', () => {
        expect(operations.length).toBeGreaterThan(300);
        expect(operations.some(operation => operation.access.startsWith('role:'))).toBe(true);
    });

    it('every route is public with a reason, signed-in with a reason, or guarded by a permission or a role module', () => {
        const unexplained = operations.filter(operation => {
            if (operation.access === 'public') return publicRoutes[operation.key] === undefined;
            if (operation.access === 'login') return loginOnly[operation.key] === undefined && !operation.path.startsWith('/me/');
            return false;
        }).map(operation => `${operation.key} (${operation.access})`);
        expect(unexplained).toEqual([]);
    });

    it('the lists of reasons hold no stale entry: every listed route still exists with the access the list says', () => {
        const byKey = new Map(operations.map(operation => [operation.key, operation.access]));
        // A route of a module that says it is public and still asks for a session: its path is missing in HTTP_REQUEST.REQUEST_WITHOUT_JWT
        const staleUnlisted = Object.keys(publicRoutes).filter(key => byKey.get(key) !== 'public')
            .map(key => byKey.has(key) ? `${key} (it asks for a session: add its path to HTTP_REQUEST.REQUEST_WITHOUT_JWT)` : `${key} (no such route)`);
        const staleLogin = Object.keys(loginOnly).filter(key => byKey.get(key) !== 'login');
        expect({ publicRoutes: staleUnlisted, loginOnly: staleLogin }).toEqual({ publicRoutes: [], loginOnly: [] });
        for (const reason of [...Object.values(publicRoutes), ...Object.values(loginOnly)]) expect(reason.length).toBeGreaterThan(10);
    });

    it('a route that names a permission names one of the catalog, and a role module has permissions', () => {
        const keys = new Set(catalog.map(entry => entry.key));
        const missing: string[] = [];
        for (const operation of operations) {
            if (operation.access === 'public' || operation.access === 'login') continue;
            if (operation.access.startsWith('role:')) {
                const prefix = `${operation.access.slice('role:'.length).toLowerCase()}.`;
                if (!catalog.some(entry => entry.key.startsWith(prefix))) missing.push(`${operation.key} -> no permission "${prefix}*"`);
            } else if (!keys.has(operation.access)) {
                missing.push(`${operation.key} -> ${operation.access}`);
            }
        }
        expect(missing).toEqual([]);
    });

    it('no platform action has the scope "organization"', () => {
        const wrong = catalog.filter(entry => entry.scope === 'organization' && PLATFORM_ACTIONS.some(pattern => pattern.test(entry.key))).map(entry => entry.key);
        expect(wrong).toEqual([]);
    });

    it('every permission with the scope "organization" is listed with its reason, and the list has no stale entry', () => {
        const organization = catalog.filter(entry => entry.scope === 'organization');
        const roleModules = Object.keys(ORGANIZATION_ROLE_MODULES).map(name => `${name.toLowerCase()}.`);
        const unlisted = organization.filter(entry => ORGANIZATION_KEYS[entry.key] === undefined && !roleModules.some(prefix => entry.key.startsWith(prefix))).map(entry => entry.key);
        expect(unlisted).toEqual([]);
        const keys = new Set(catalog.map(entry => entry.key));
        const stale = Object.keys(ORGANIZATION_KEYS).filter(key => !keys.has(key) || catalog.find(entry => entry.key === key)!.scope !== 'organization');
        expect(stale).toEqual([]);
    });

    it('a route guarded by a role module of the scope "organization" is in the list of company modules', () => {
        const hole: string[] = [];
        for (const operation of operations) {
            if (!operation.access.startsWith('role:')) continue;
            const module = operation.access.slice('role:'.length);
            const prefix = `${module.toLowerCase()}.`;
            const organization = catalog.some(entry => entry.key.startsWith(prefix) && entry.scope === 'organization');
            if (organization && ORGANIZATION_ROLE_MODULES[module] === undefined) hole.push(`${operation.key} (${module})`);
        }
        expect(hole).toEqual([]);
    });

    it('a route guarded by a permission of the scope "organization" belongs to a module that declares company rows', () => {
        const tenantModules = new Set(moduleRegistry.list().filter(definition => (definition.tenantEntities ?? []).length > 0).map(definition => definition.name));
        // Rows without tenantEntities: the roles are a list of the application; report_dashboards and schedules carry the space of
        // the company ("org:<id>"), like the tasks of the AI, and every query of their service is bound to it (Reports.e2e and
        // Schedules.e2e: 404 from another company)
        // mcp.organization: one row per company, keyed by the company of the token (McpConnect.e2e: company B never changes A)
        const exceptions = new Set(['role.get_all', 'report.manage', 'schedule.use', 'mcp.organization']);
        const hole = catalog
            .filter(entry => entry.scope === 'organization' && !exceptions.has(entry.key) && !tenantModules.has(entry.module))
            .map(entry => `${entry.key} (module ${entry.module})`);
        expect(hole).toEqual([]);
    });
});
