import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import RbacController from "@TenshiJS/builtin/role/controllers/RbacController";
import { ROLE_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { namedSchema } from "@TenshiJS/openapi/NamedSchemas";
import { SUPPORTED_LANGUAGES } from "@TenshiJS/i18n/Languages";
import { IN_LANGUAGE, ROLE_IN_LANGUAGE } from "@TenshiJS/i18n/TranslationSchemas";

/** The permissions of the role routes (declared by the module roles, tenshi/builtin/role/RolesModule.ts). */
export const ROLE_PERMISSIONS = Object.freeze({
    /** List the roles and the catalog (the permission of the module ROLE, function GET_ALL) */
    READ: "role.get_all",
    /** Create, change and delete roles and set their permissions (only the super admin at first) */
    MANAGE: "role.manage",
    /** Give a role to a user */
    ASSIGN: "role.assign",
});

const PERMISSION_TEXT = {
    type: ["object", "null"], required: ["name", "description"],
    properties: { name: { type: "string" }, description: { type: ["string", "null"] } },
};

/** One permission of GET /permissions. */
export const PERMISSION_SCHEMA = {
    type: "object",
    required: ["key", "module", "name", "description", "texts", "scoped", "scope", "is_ui"],
    properties: {
        key: { type: "string" },
        module: { type: "string" },
        name: { type: ["string", "null"], description: "For people, in the language of Accept-Language; null when the permission declares no text" },
        description: { type: ["string", "null"] },
        texts: {
            type: ["object", "null"], description: "The name and description in every active language (PREFERENCES.LANGUAGES); null when the permission has none",
            properties: Object.fromEntries(SUPPORTED_LANGUAGES.map(language => [language, PERMISSION_TEXT])),
        },
        scoped: { type: "boolean", description: "It can be given for the rows of the user only (scope own)" },
        scope: { type: "string", enum: ["platform", "organization"], description: "Where it reaches" },
        is_ui: { type: "boolean", description: "A screen or menu of the front end (ui.*)" },
    },
};

export const PERMISSION_EXAMPLE = {
    key: "organization.billing", module: "billing", name: "Manage billing",
    description: "Subscribe, change or cancel the plan, buy credit packs and redeem coupons for the company.",
    texts: {
        en: { name: "Manage billing", description: "Subscribe, change or cancel the plan, buy credit packs and redeem coupons for the company." },
        es: { name: "Gestionar los cobros", description: "Contratar, cambiar o cancelar el plan, comprar paquetes de créditos y canjear cupones para la empresa." },
    },
    scoped: false, scope: "organization", is_ui: false,
};

const text = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const maybeText = () => ({ type: ["string", "null"] });

/** The "data" of GET /me/context. */
const CONTEXT_SCHEMA = namedSchema("SessionContext", {
    type: "object",
    required: ["user", "role", "organization", "agency_access", "branding", "support", "can_create_organization", "create_organization_denied", "pending_invitations", "permissions", "ui", "modules", "tenancy", "preferences", "sessions", "plan_intent", "consents_missing", "newsletter"],
    properties: {
        can_create_organization: {
            type: "boolean",
            description: "Whether this account may create a company now (platform role, TENANCY.USERS_CAN_CREATE_ORGANIZATIONS and the limit TENANCY.MAX_OWNED_ORGANIZATIONS); always false in single mode. Hide the button when false.",
        },
        create_organization_denied: {
            type: ["string", "null"], enum: ["organization_limit", "creation_not_allowed", null],
            description: "Why it may not: the reason POST /organization/add would answer. organization_limit: the account owns the most companies the app allows (say so beside a disabled button); creation_not_allowed: its role or the switch does not allow it. null when it may.",
        },
        pending_invitations: {
            type: "integer", minimum: 0,
            description: "How many invitations wait for this account (what GET /me/invitations lists): show a way to them even when the account already works in a company. 0 when the email of the account is not proven (verified_at) and in single mode.",
        },
        user: { type: "object", required: ["id", "email", "name"], properties: { id: text(), email: { type: "string", format: "email" }, name: text() } },
        role: {
            type: "object", required: ["code", "name", "description", "level", "system_key"],
            properties: { code: text(), name: { ...maybeText(), description: ROLE_IN_LANGUAGE },
                          description: { ...maybeText(), description: `What the role is for, from the roles table. ${ROLE_IN_LANGUAGE}. null when the role has none (write your own text then). Added in 2.1x` },
                          level: { type: "integer" }, system_key: { type: ["string", "null"], enum: ["super_admin", "admin", "client", "owner", null] } },
        },
        organization: {
            type: ["object", "null"], required: ["id", "name", "role", "closes_at", "kind"],
            properties: {
                id: text(), name: maybeText(), role: text("The role in this organization"),
                kind: {
                    type: "string", enum: ["standard", "agency", "client"],
                    description: "The same kind GET /me/organizations shows (one source). agency: the company owns a client workspace (not handed over nor closed) or its plan allows them " +
                        "(TENANCY.SUB_ACCOUNTS): the web calls GET /me/client_workspaces; client: the person entered a client workspace its agency still owns, through the agency (see agency_access); " +
                        "standard: everything else (a workspace that was handed over too). The people of a client workspace always see standard.",
                },
                closes_at: {
                    type: ["string", "null"], format: "date-time",
                    description: "When its closing is scheduled (DELETE /organization/delete with a paid period left): the moment it closes. Every member may be told; null when nothing is scheduled.",
                },
            },
        },
        agency_access: {
            type: ["object", "null"], required: ["agency_id", "agency_name", "agency_role"],
            description: "Only for a person of an agency who entered one of its client workspaces (organization.kind client): the agency and the role the person has in it. null for everybody else: the people of a client never learn there is an agency.",
            properties: { agency_id: text(), agency_name: text(), agency_role: text("The role of the person in the agency") },
        },
        branding: {
            type: ["object", "null"], required: ["display_name", "logo_url", "accent_color", "hide_powered_by"],
            description: "The branding of the active company that applies now (TENANCY.ORG_BRANDING basic or white_label and a plan that includes it): the web paints the shell with it. null in single mode, with no company, with the switch off, or when the plan does not include the feature (what the company saved is kept, not applied).",
            properties: {
                display_name: text("The name the company shows: its display name, or its name"),
                logo_url: { type: ["string", "null"], description: "The address of the logo, relative to the API (GET it with no token); null: no logo" },
                accent_color: { type: ["string", "null"], description: "#rrggbb; null: the color of the SaaS" },
                hide_powered_by: { type: "boolean", description: "true: hide the brand of the SaaS (white label only)" },
            },
        },
        support: {
            type: ["object", "null"], required: ["mode", "until", "reason", "organization_id"],
            description: "Set when this session is a support visit (the platform super admin entered the company with POST /organization/support_session): show a banner with the reason and the end time. null in a normal session.",
            properties: {
                mode: { type: "string", enum: ["read", "write"], description: "read: only reading answers; write: everything except handing the company over and closing it" },
                until: { type: "string", format: "date-time", description: "When the visit ends; after it the tokens answer 401 support_visit_ended" },
                reason: text("The reason the visit was opened with"), organization_id: text(),
            },
        },
        permissions: {
            type: "array",
            items: { type: "object", required: ["key", "scope"], properties: { key: text(), scope: { type: "string", enum: ["all", "own"] } } },
        },
        ui: { type: "array", items: text(), description: "The ui.* keys: the screens and menus the role may show" },
        modules: { type: "array", items: text(), description: "The modules that are on" },
        tenancy: { type: "string", enum: ["single", "multi"] },
        preferences: { type: "object", required: ["locale", "theme"], properties: { locale: text(), theme: text() } },
        sessions: {
            type: "object", required: ["max_per_user", "on_limit"],
            properties: { max_per_user: { type: "integer", description: "0 = no limit" }, on_limit: { type: "string", enum: ["close_oldest", "refuse_new"] } },
        },
        plan_intent: {
            type: ["object", "null"], required: ["plan_code", "price_id", "quantity", "plan_name", "created_date", "has_plan"],
            description: "The plan this PERSON chose before paying (PUT /me/plan_intent, or plan_intent of POST /auth/register): after the company exists the web sends the person to pay it. It is the same in every company. null when there is none, it expired (PLANS.INTENT_TTL_DAYS days), or the module billing is off. It goes away by itself when a subscription is born or the person picks another plan.",
            properties: { plan_code: text(), price_id: { type: ["integer", "null"] }, quantity: { type: ["integer", "null"], description: "The seats chosen, for a price per seat (2.1r); the checkout sends it as quantity" }, plan_name: text(IN_LANGUAGE), created_date: { type: "string", format: "date-time" },
                has_plan: { type: "boolean", description: "Who pays in this session has a plan already (bought, on trial or given by an admin): the choice is only an idea of another plan, and the web does not send the person to choose again. Added in 2.5" } },
        },
        consents_missing: {
            type: "array",
            description: "The consents of PRIVACY.REQUIRED_CONSENTS (the same list as required_consents of GET /app/capabilities) that this account has not accepted at their current version: a social login brings none, and a project that publishes a new version of a text asks again. [] when it has them all. The backend only informs; the front end shows the screen and sends POST /privacy/consents (or /privacy/consents/batch).",
            items: { type: "object", required: ["type", "version"], properties: { type: text(), version: text() } },
        },
        newsletter: {
            type: ["object", "null"], required: ["subscribed", "answered"],
            description: "The news by email of this person, while the application asks for them (EMAIL.NEWSLETTER.ENABLED, the same as newsletter of GET /app/capabilities); null when it does not, and for the super admin. answered false: nobody asked them yet (a social login, or an account from before), so the front end asks once and sends the yes or the no in PUT /me/profile news_emails.",
            properties: { subscribed: { type: "boolean" }, answered: { type: "boolean" } },
        },
    },
});

const CONTEXT_EXAMPLE = {
    user: { id: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", email: "owner@example.com", name: "Example Owner" },
    role: { code: "admin", name: "Administrator", description: "Manages an organization: its members, invitations, roles inside it, billing and settings.", level: 60, system_key: "admin" },
    organization: { id: "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70", name: "Example Inc.", role: "admin", closes_at: null, kind: "standard" },
    agency_access: null,
    branding: null,
    support: null,
    can_create_organization: true,
    create_organization_denied: null,
    pending_invitations: 0,
    permissions: [{ key: "user.get_all", scope: "all" }, { key: "document.get_all", scope: "own" }],
    ui: ["ui.users", "ui.organizations"],
    modules: ["auth", "organizations", "preferences", "users"],
    tenancy: "multi",
    preferences: { locale: "en", theme: "system" },
    sessions: { max_per_user: 0, on_limit: "close_oldest" },
    plan_intent: { plan_code: "pro", price_id: 12, quantity: null, plan_name: "Pro", created_date: "2026-12-01T09:00:00.000Z", has_plan: false },
    consents_missing: [{ type: "terms", version: "2026-01" }],
    newsletter: { subscribed: false, answered: false },
};

/**
 * The roles and permissions in the database. The rules of the levels (nobody manages
 * a role or user of their level or higher, nobody gives what they do not have) are in RoleGuard.
 *
 *   GET    /me/permissions                 the role, its permissions and its "ui.*" keys   (any JWT)
 *   GET    /me/context                     user, role, organization, permissions, modules, tenancy, preferences (any JWT)
 *   GET    /roles                          the global roles of a level lower than yours     (role.get_all)
 *   GET    /roles/:code                    one of them with its permissions; 404 at your level or higher   (role.get_all)
 *   GET    /permissions                    the catalog of permissions                      (role.get_all)
 *   POST   /roles                          { code, name, level, description?, is_public?, is_default? }   (role.manage)
 *   PUT    /roles/:code                    { name?, description?, level?, is_public?, is_default? }       (role.manage)
 *   DELETE /roles/:code                    a role without users (never a system role)      (role.manage)
 *   PUT    /roles/:code/permissions        { permissions: ["x.y", { key, scope }] }        (role.manage)
 *   PUT    /users/:id/role                 { role_code } (closes the sessions of the user) (role.assign)
 */
class RbacRoutes extends GenericRoutes {
    constructor() {
        super(new RbacController(), "/roles");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as RbacController;

        this.router.get(`/me/permissions`, (req: Request, res: Response) => controller().myPermissions(this.handler(req, res, "myPermissions")));
        this.router.get(`/me/context`, (req: Request, res: Response) => controller().myContext(this.handler(req, res, "myContext")));
        this.describe("get", base, {
            summary: "The global roles of a level lower than the caller's",
            description: "Nobody sees the roles of their own level or higher (the super admin sees all). GET /roles/:code of one of those answers 404, as if it did not exist. " +
                         `name and description: ${ROLE_IN_LANGUAGE}.`,
            paged: true, list: ROLE_LIST,
        });
        this.describe("get", `/permissions`, {
            summary: "The catalog of permissions, with a name and description for people in every active language",
            description: "name and description come in the language of Accept-Language (en, es, pt-BR, zh-CN or ja; the default one for any other); texts has every active language. " +
                         "A permission without texts has name null: show its key.",
            response: { type: "array", items: PERMISSION_SCHEMA },
            responseExample: [PERMISSION_EXAMPLE],
        });
        this.describe("get", `/me/context`, {
            summary: "The context of the session: user, role, organization, permissions, modules, tenancy and preferences",
            description: "One answer for a web to build its menu and its guards. It comes from the cache of the permissions. Any signed-in user may read it.",
            response: CONTEXT_SCHEMA,
            responseExample: CONTEXT_EXAMPLE,
        });
        this.router.get(`${base}`, (req: Request, res: Response) =>
            controller().listRoles(this.handler(req, res, "listRoles", ROLE_PERMISSIONS.READ)));
        this.router.post(`${base}`, (req: Request, res: Response) =>
            controller().createRole(this.handler(req, res, "createRole", ROLE_PERMISSIONS.MANAGE)));
        this.router.get(`${base}/:code`, (req: Request, res: Response) =>
            controller().getRole(this.handler(req, res, "getRole", ROLE_PERMISSIONS.READ)));
        this.router.put(`${base}/:code`, (req: Request, res: Response) =>
            controller().updateRole(this.handler(req, res, "updateRole", ROLE_PERMISSIONS.MANAGE)));
        this.router.delete(`${base}/:code`, (req: Request, res: Response) =>
            controller().deleteRole(this.handler(req, res, "deleteRole", ROLE_PERMISSIONS.MANAGE)));
        this.router.put(`${base}/:code/permissions`, (req: Request, res: Response) =>
            controller().setPermissions(this.handler(req, res, "setRolePermissions", ROLE_PERMISSIONS.MANAGE)));
        this.router.get(`/permissions`, (req: Request, res: Response) =>
            controller().listPermissions(this.handler(req, res, "listPermissions", ROLE_PERMISSIONS.READ)));
        this.router.put(`/users/:id/role`, (req: Request, res: Response) =>
            controller().assignRole(this.handler(req, res, "assignRole", ROLE_PERMISSIONS.ASSIGN)));

        // The bodies (RbacValidations checks them: the same limits)
        const roleFields = {
            name: { type: "string", minLength: 1, maxLength: 150, description: "The name people see, the same in every language. Sending back a text of Tenshi, in any language, is not a change" },
            description: { type: ["string", "null"], maxLength: 500 },
            level: { type: "integer", minimum: 1, maximum: 99, description: "Nobody manages a role or a user of their level or higher; 100 is the super admin and cannot be given" },
            is_public: { type: "boolean", description: "Whether the role may be chosen when an account is made" },
            is_default: { type: "boolean", description: "The role a new account gets" },
            is_org_assignable: { type: "boolean", description: "Whether the admin of a company may give it (multi-tenant)" },
            org_editable: { type: "boolean", description: "Whether the admin of a company may edit it (multi-tenant)" },
        };
        this.describe("post", `${base}`, {
            summary: "Create a role",
            body: {
                type: "object", required: ["code", "name", "level"],
                properties: { code: { type: "string", pattern: "^[A-Za-z0-9_.:-]{1,100}$", description: "Letters, digits or _ . : - (at most 100); it never changes" }, ...roleFields },
            },
            example: { code: "support", name: "Support", level: 30, description: "Reads the accounts" },
        });
        this.describe("put", `${base}/:code`, {
            summary: "Edit a role (send at least one field; the code never changes)", body: { type: "object", minProperties: 1, properties: roleFields }, example: { name: "Support team" },
        });
        this.describe("put", `${base}/:code/permissions`, {
            summary: "Replace the permissions of a role with this list",
            body: {
                type: "object", required: ["permissions"],
                properties: {
                    permissions: {
                        type: "array", maxItems: 500, description: "A key is the scope \"all\"; { key, scope } may say \"own\" (only the rows of the user)",
                        items: {
                            oneOf: [
                                { type: "string", pattern: "^[a-z][a-z0-9_]*(\\.[a-z0-9_]+){1,4}$", description: "A permission key such as document.update" },
                                { type: "object", required: ["key"], properties: { key: { type: "string", pattern: "^[a-z][a-z0-9_]*(\\.[a-z0-9_]+){1,4}$" }, scope: { type: "string", enum: ["own", "all"], default: "all" } } },
                            ],
                        },
                    },
                },
            },
            example: { permissions: ["document.get_all", { key: "document.update", scope: "own" }] },
        });
        this.describe("put", `/users/:id/role`, {
            summary: "Give a user a role (never one of the level of the caller or higher)",
            body: { type: "object", required: ["role_code"], properties: { role_code: { type: "string", pattern: "^[A-Za-z0-9_.:-]{1,100}$", description: "The code of a role of GET /roles" } } },
            example: { role_code: "support" },
        });
    }
}

export default RbacRoutes;
