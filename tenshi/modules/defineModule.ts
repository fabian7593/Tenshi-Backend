import type { Router } from "express";
import type { DataSource, EntitySchema } from "typeorm";
import type { PrivacyHandler } from "tenshi/privacy/PrivacyRegistry";
import type { EventBus } from "tenshi/events/EventBus";
import type { TenshiEventMap } from "tenshi/events/TenshiEvents";
import type { JobQueue } from "tenshi/queue/JobQueue";
import type { AppConfig } from "tenshi/config/ConfigManager";
import type { JsonSchema } from "tenshi/ai/json/JsonSchema";
import { DatasetDefinition, checkDataset } from "tenshi/reports/DatasetDefinition";
import { CreditTypeDeclaration, PlanFeatureDeclaration, PlanLimitDeclaration, checkPlanOptions } from "tenshi/billing/PlanOptionDefinition";
import { UDC_TYPE_NAME, UdcListDeclaration, checkUdcLists } from "tenshi/modules/UdcListDefinition";
import { Language, SUPPORTED_LANGUAGES, isSupportedLanguage } from "tenshi/i18n/Languages";

/*
    A module of the application: one feature with everything it brings, declared in one place.

        export const ordersModule = defineModule({
            name: "orders",
            version: "1.0.0",
            description: "Orders of the shop",
            dependsOn: ["payments"],
            routes: () => [new OrderRoutes()],
            entities: [Order, OrderLine],
            migrations: [path.join(APP_MIGRATIONS_DIR, "orders")],
            jobs: [{ name: "orders:expire", cron: "0 * * * *", handler: () => expireOrders() }],
            subscribers: (bus) => bus.on("payment.succeeded", markPaid, { name: "orders:paid" }),
            privacy: [orderPrivacyHandler],
            permissions: [{ module: "ORDER", actions: ["CREATE", "GET_ALL"] }],
            udcTypes: ["ORDER_CANCEL_REASON"],
            auditedActions: ["order.created", "order.canceled"],
            tenantEntities: [Order, OrderLine],   // multi-tenant: their rows belong to an organization
        });

    The section MODULES of tenshi-config.json says which ones are on ("orders": true); the table
    tenshi_modules says which ones are installed (see ModuleRegistry.ts for every rule).
*/

/** Anything with a getRouter() (every GenericRoutes), or an Express Router. */
export type RouterSource = { getRouter(): Router } | Router;

export type ModuleEntity = Function | string | EntitySchema;

/**
 * Whose a row of a tenant entity is: the account it belongs to. Only `npm run tenancy:to-multi -- --strategy=per-user`
 * reads it (every account gets its own organization and its rows go there); nothing else changes. Say it one way:
 *
 *   { userColumn: "user_id" }                       the column of the entity that holds the id of the account
 *   { parent: RagDocument, column: "document_id" }  the row follows its parent (a chunk follows its document, the
 *                                                   document follows its account); the parent must be a tenant
 *                                                   entity with its own ownedBy. `parentColumn` is the key of the
 *                                                   parent (default "id")
 *
 * Optional, in either form:
 *   billingColumn  a column that holds the owner of the quota (the user in single mode, the organization in multi,
 *                  like uploads.owner_id): it is rewritten to the organization together with the tenant column
 *   onlyWhen       { column: "source", equals: "rag_chunk" }: the rule is only for the rows with that value (the other
 *                  rows are listed as "no clear owner", never guessed)
 *
 * An entity with no ownedBy whose rows have no organization stops the per-user move (the message says what to declare
 * or to use --strategy=shared). The tables of billing and credits do not need it: moveBillingOwners moves them.
 */
export type TenantRowOwner = {
    /** The column of the entity that holds the id of the account that owns the row */
    userColumn?: string;
    /** The parent the row follows (a tenant entity), and the column of this entity that points to it */
    parent?: ModuleEntity;
    column?: string;
    /** The key of the parent that the column points to (default "id") */
    parentColumn?: string;
    /** A column that holds the owner of the quota (user in single mode, organization in multi); it follows the tenant column */
    billingColumn?: string;
    /** Only the rows with this value in this column follow the rule */
    onlyWhen?: { column: string; equals: string };
};

/**
 * An entity whose rows belong to one organization (multi-tenant): the entity alone (its
 * column is "tenant_id"), or { entity, column, ownedBy } for another column name and/or to say whose its rows are
 * (see TenantRowOwner: the move `tenancy:to-multi --strategy=per-user` needs it).
 */
export type TenantEntity = ModuleEntity | { entity: ModuleEntity; column?: string; ownedBy?: TenantRowOwner };

/** A move of the data between single and multi-tenant mode, as a module sees it (see tenancyMoved). */
export interface TenancyMove {
    /** The mode the data goes to */
    to: "multi" | "single";
    /** Runs SQL inside the transaction of the move */
    query: (sql: string, params?: unknown[]) => Promise<any>;
}

/** A column name: letters, digits and "_" (it is written in the SQL of the filter). */
export const COLUMN_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** A scheduled job of a module (JOBS.ENABLED; it only runs while the module is on). */
export interface ModuleJob {
    /** Unique in the application, e.g. "tenshi:purge-jobs" */
    name: string;
    /** A cron expression (node-cron); a function is read again when the configuration is reloaded (a pace that is a setting) */
    cron: string | (() => string);
    handler: () => Promise<unknown> | unknown;
}

/**
 * A permission of a module. Two ways to write it (both are seeded in the table permissions at every
 * start, see tenshi/rbac):
 *
 *   { module: "PAYMENT", actions: ["GET_ALL", "UPDATE"] }
 *        the routes built with isValidateRole("PAYMENT") (the names of Tenshi 1.x): they become the
 *        permissions "payment.get_all" and "payment.update", and the admin role gets them;
 *   { key: "role.manage", description: "...", grantTo: [] }
 *        a permission of its own, checked with requirePermission("role.manage"); "ui.*" keys are
 *        screens and menus of the front end (GET /me/permissions lists them).
 */
export interface ModulePermission {
    /** The module name of the routes, e.g. "PAYMENT" (with [actions]) */
    module?: string;
    /** The functions of that module: CREATE, UPDATE, DELETE, GET_BY_ID, GET_ALL... */
    actions?: string[];
    /** A permission key "module.action" or "ui.screen" (instead of module + actions) */
    key?: string;
    description?: string;
    /** The permission can be given for the rows of the user only (scope "own"). Default: true for module + actions */
    scoped?: boolean;
    /**
     * The system roles that get it when it is first seeded (default ["admin"]; the super admin has
     * every permission). "owner" is the owner of an organization (multi-tenant): it also gets what
     * the client gets.
     */
    grantTo?: Array<"admin" | "client" | "owner">;
    /**
     * The system roles that get it only for their own rows (scope "own") when it is first seeded: a client that creates,
     * reads and changes its own habits and never sees the ones of another client. The routes say whose a row is with
     * setOwnerField("user_id"). A role in both lists gets every row. "owner" gets what the client gets, as in grantTo.
     */
    grantOwn?: Array<"admin" | "client" | "owner">;
    /**
     * With companies (TENANCY.MODE "multi"), the members of a company (the client role, "Member" on the screens) get it when it
     * is first seeded, for the rows of their company: the team sees what the company works with. Without companies it gives
     * nothing, on purpose: there every account that registers is a client and no row is filtered by company, so "client" in
     * grantTo would open the rows of everybody. Only for a permission of the scope "organization".
     */
    grantMembers?: boolean;
    /**
     * Where the permission reaches (multi-tenant): "platform" = the whole application (every organization, the
     * catalogs, the audit...), only for the super admin; "organization" = inside the active organization, so the
     * admin of an organization may hold it. Default: "organization" when the module declares tenantEntities (its
     * rows already belong to one organization), else "platform". In single mode it changes nothing. See
     * docs roles-and-permissions.
     */
    scope?: PermissionArea;
    /**
     * The name and description of the permission for people, by language (the screen of roles shows them next to the key).
     * English is the default; a language without text answers the English one. GET /permissions answers them (see texts).
     * The permissions of Tenshi have theirs in files (tenshi/data/json/i18n/permissions.<language>.json); what a module
     * declares here wins.
     */
    texts?: PermissionTexts;
}

/** The name and the description of a permission in one language. */
export interface PermissionText {
    name: string;
    description?: string;
}

/** The texts of a permission by language ({ en, es, "pt-BR", "zh-CN", ja }, each one optional). */
export type PermissionTexts = Partial<Record<Language, PermissionText>>;

/** Where a permission reaches (see ModulePermission.scope). */
export type PermissionArea = "platform" | "organization";

/**
 * The routes of a module without a permission and why, by "METHOD /path/{param}" as openapi.json writes it: the ones anybody may
 * call (their path is in HTTP_REQUEST.REQUEST_WITHOUT_JWT), and the ones of any signed-in account.
 */
export interface OpenRoutes {
    public?: Record<string, string>;
    signedIn?: Record<string, string>;
}

const ROUTE_KEY = /^(GET|POST|PUT|PATCH|DELETE) \/\S*$/;

/** The open routes of a module, checked: a route by its method and its path, and a reason somebody can read. */
function checkOpenRoutes(routes: OpenRoutes | undefined, name: string): Required<OpenRoutes> {
    const listOf = (kind: keyof OpenRoutes): Record<string, string> => {
        const list = routes?.[kind] ?? {};
        for (const [route, reason] of Object.entries(list)) {
            if (!ROUTE_KEY.test(route)) {
                throw new Error(`The module "${name}": openRoutes.${kind} names a route as "GET /orders/{id}", not "${route.slice(0, 100)}"`);
            }
            if (typeof reason !== "string" || reason.trim().length < 10) {
                throw new Error(`The module "${name}": openRoutes.${kind} needs the reason of "${route}", in a sentence`);
            }
        }
        return { ...list };
    };
    return { public: listOf("public"), signedIn: listOf("signedIn") };
}

/** A permission key: lowercase words split by dots ("payment.update", "ui.menu.reports"). */
export const PERMISSION_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,4}$/;

/**
 * A route of the module offered as a tool of the MCP server of Tenshi (module mcp). Nothing is
 * offered unless a module declares it here. A call runs THAT route with the identity of the MCP token,
 * so its permission, its tenant, its credits, its validations and its audit apply as for any request:
 *
 *   { name: "ai_chat", description: "Chat with the assistant of the application", operation: "POST /ai/chat",
 *     permission: "ai.create", fixed: { stream: false } }
 */
export interface ModuleMcpTool {
    /** Unique in the application: lowercase letters, digits and "_" ("ai_chat") */
    name: string;
    /** What it does, for the model that chooses it (one or two sentences) */
    description: string;
    /** The route it runs, as "METHOD /path" ("GET /ai/conversations/:id"): its input comes from openapi.json */
    operation: string;
    /** The permission the user needs (the same the route checks), e.g. "ai.create" */
    permission: string;
    /** It only reads: the MCP clients may run it without asking (the hint readOnlyHint). Default false */
    readOnly?: boolean;
    /** Values the tool always sends, hidden from the model ({ stream: false }) */
    fixed?: Record<string, unknown>;
    /** 3.1.22: false = not offered to the agents of the app (a tool that calls a model, for example). Default true */
    forAgents?: boolean;
    /**
     * 3.1.22: keys of the answer never given to a model nor kept in a run: secrets the route answers only for a person, such
     * as the token and the link of an invitation, which the server sends by email ({ hidden: ["token", "accept_url"] })
     */
    hidden?: string[];
    /**
     * 3.1.23: the optional arguments offered to the model, each one with what it is in plain words ({ q: "Part of a name; leave
     * it out for everybody" }). The other optional ones of the route (pages, sorts, dates) are not offered: a small model fills
     * in what it sees. A required one is always offered. Without this key, every argument of the route is.
     */
    arguments?: Record<string, string>;
    /**
     * 3.1.23: the only keys of the answer (of each row, when it is a list) a model reads: names and states instead of
     * identifiers and dates. Fewer credits, and better answers. Without this key, the whole answer.
     */
    fields?: string[];
    /**
     * 3.1.24: how the person who approves a call reads the values that are codes, by argument: "Collaborator" for the role
     * "CUSTOMER". Beside the exact arguments, never instead of them; it may also name one the model left out (its default).
     */
    texts?: (args: Record<string, unknown>, person: ToolPerson) => Promise<Record<string, string>>;
    /**
     * 3.1.25: what depends on who uses it: its description and its arguments for this person (the data they may ask about), or
     * null when it offers them nothing: it is then not offered. Read each time the tools are listed.
     */
    prepare?: (person: ToolPerson) => Promise<{ description?: string; inputSchema?: JsonSchema } | null>;
    /**
     * 3.1.25: what the chat draws under an answer that used it, from the arguments of the call: { kind, data }. The message
     * keeps it, so data says what to ask again (a query), never the answer. null: nothing to draw.
     */
    card?: (args: Record<string, unknown>, person: ToolPerson) => Promise<ToolCard | null>;
}

/** Something a screen draws under an answer of the chat: each kind has its component in the web ("report"). */
export interface ToolCard {
    kind: string;
    data: Record<string, unknown>;
}

/** Who reads the texts of a call, or uses a tool. */
export interface ToolPerson {
    userId: string;
    organizationId: string | null;
    language: Language;
    /** 3.1.27: only in `prepare`: the role of the person here, and whether it is the super admin */
    role?: string | null;
    isAdmin?: boolean;
}

/** A prompt of the registry of prompts (tenshi/ai/prompts) offered as an MCP prompt (module mcp). */
export interface ModuleMcpPrompt {
    /** The key in the registry ("ai.task_extractor"): also its MCP name */
    key: string;
    description: string;
    /** The permission the user needs to read it */
    permission: string;
}

/** The name of an MCP tool of Tenshi. */
export const MCP_TOOL_NAME = /^[a-z][a-z0-9_]{0,47}$/;
/** The operation of an MCP tool: an HTTP method and a path of the application ("POST /ai/chat"). */
export const MCP_OPERATION = /^(GET|POST|PUT|PATCH|DELETE) (\/[A-Za-z0-9_.:{}-]*)+$/;
/** The key of a prompt of the registry (the same rule as tenshi/ai/prompts/PromptContent.ts). */
const MCP_PROMPT_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_-]+){0,5}$/;

/** The event bus as a module sees it: its subscribers only run while the module is on. */
export type ModuleEventBus = Pick<EventBus<TenshiEventMap>, "on" | "onDurable" | "off">;

/** The durable queue as a module sees it: its job types are only taken while the module is on. */
export type ModuleJobQueue = Pick<JobQueue, "register">;

export interface TenshiModuleDefinition {
    /** Lowercase letters, digits, "_" and "-": the key in MODULES and in tenshi_modules ("payments") */
    name: string;
    /** Saved in tenshi_modules when it is installed */
    version: string;
    description: string;
    /** Always on (config, auth, users, roles, logs, health, audit, privacy): MODULES cannot turn it off */
    core?: boolean;
    /** On when MODULES does not name it (default false; true for a core module) */
    enabledByDefault?: boolean;
    /** Modules that must be on while this one is on */
    dependsOn?: string[];
    /** The routers of the module (built once at start). They answer 404 while the module is off */
    routes?: () => RouterSource[];
    /** Mounted before the maintenance, the rate limit and the JWT/API key checks (only /health and /ready) */
    mountsBeforeSecurity?: boolean;
    /** The messages.json key answered (404) by its routes while the module is off (default MODULE_DISABLED) */
    disabledMessage?: string;
    /** Its TypeORM entities: registered only when the module is on or installed */
    entities?: ModuleEntity[];
    /** Its migration folders: loaded only when the module is on or installed (its tables are never created otherwise) */
    migrations?: string[];
    /** Tables without an entity that belong to the module (the entity tables are found by themselves) */
    tables?: string[];
    /** Scheduled jobs (they skip their run while the module is off) */
    jobs?: ModuleJob[];
    /** Handlers of the durable queue */
    queueHandlers?: (queue: ModuleJobQueue) => void;
    /** Subscribers of the event bus */
    subscribers?: (bus: ModuleEventBus) => void;
    /** Anything else the module sets up once at start, when it is loaded (on or installed) */
    onLoad?: () => void;
    /**
     * The rows the module needs in its own tables, written at start after the migrations (and in
     * npm run setup / migration:run) while it is loaded. It must only ADD what is missing (it runs at
     * every start, maybe in several processes at once): the billing module seeds its sample plans.
     */
    seed?: (dataSource: DataSource, config: AppConfig) => Promise<unknown>;
    /**
     * The rows for what the other modules declare in their onLoad, written at each start of the application once all of them
     * ran (a seed runs before, when the database connects). It must only ADD what is missing: the notification module writes
     * here the texts of the notices of every module, whatever their order is.
     */
    seedDeclared?: (dataSource: DataSource, config: AppConfig) => Promise<unknown>;
    /** What the module exports and erases for GET /privacy/export and DELETE /privacy/account */
    privacy?: PrivacyHandler[];
    /** Its permissions (seeded by the roles of the database in phase A2) */
    permissions?: ModulePermission[];
    /**
     * What the plans may include of this module: the features, the limits and the kinds of credits its code asks for, with their names
     * for people (tenshi/billing/PlanOptionDefinition.ts). The editor of plans offers them, so nobody types a code by heart.
     */
    planFeatures?: PlanFeatureDeclaration[];
    planLimits?: PlanLimitDeclaration[];
    creditTypes?: CreditTypeDeclaration[];
    /** The types of the UDC lists the module uses (units_dynamic_central.type) */
    udcTypes?: string[];
    /**
     * The same lists with a name for people and the options they start with (tenshi/modules/UdcListDefinition.ts): a field uses one with
     * `static choices = { kind: udcList("PET_KIND") }`, and whoever runs the SaaS edits it on a screen. Their types need not be in udcTypes.
     */
    udcLists?: UdcListDeclaration[];
    /** The actions it always writes to the audit trail ("payment.refunded") */
    auditedActions?: string[];
    /**
     * Multi-tenant (TENANCY.MODE = "multi"): its entities whose rows belong to an organization.
     * GenericRepository fills and filters their tenant column ("tenant_id") with the organization of
     * the request (see tenshi/tenancy). In single mode nothing changes. Each one may say whose its rows are
     * (`{ entity, ownedBy: { userColumn: "user_id" } }`, see TenantRowOwner): `tenancy:to-multi --strategy=per-user`
     * needs it to put the rows of every account in its own organization.
     */
    tenantEntities?: TenantEntity[];
    /**
     * Its entities whose rows belong to a person (the column user_id): a habit, a note, a deck of cards. The primary key may be
     * any: a column id, the person itself or several columns. Three things come with it:
     *  - a row can only point to rows of the same person (400 invalid_reference, as for an id that does not exist);
     *  - GET /privacy/export has them, and DELETE /privacy/account erases them (a handler of `privacy` with the name of the
     *    module takes the place of this one);
     *  - with grantOwn and setOwnerField("user_id"), a client only reaches its own.
     * List the parents first: they are erased from the last one to the first one.
     */
    personalEntities?: ModuleEntity[];
    /**
     * Its routes that ask for no permission, each one with the reason in a sentence. The audit of the routes
     * (test/e2e/RouteAccess.e2e.test.ts) refuses one that nobody explains, and one that is explained here and is not so any more:
     *
     *   openRoutes: {
     *       public: { "GET /menu": "the menu of the restaurant, for who has no account" },
     *       signedIn: { "GET /order/mine": "the orders of the person of the token" },
     *   }
     *
     * It opens nothing: who may call a route is said by the route itself (see OpenRoutes).
     */
    openRoutes?: OpenRoutes;
    /**
     * Phase 4: what the module rewrites itself when `tenancy:to-multi` or `tenancy:to-single` moves the data, after the
     * tenant columns are filled and the sources of the RAG moved, in the same transaction (a key that names the account
     * in single mode and the organization in multi, like the space of the chat for the customers). Raw SQL on the names
     * of the tables: the module may be off or never installed (check that its tables exist). Returns the rows it moved.
     */
    tenancyMoved?: (move: TenancyMove) => Promise<number>;
    /**
     * The module works only while this answers true (its routes answer 404, its jobs and subscribers
     * stop), even when it is on and loaded. For a core module whose tables exist in every
     * installation but that one setting turns on: the module organizations follows TENANCY.MODE.
     */
    activeWhen?: (config: AppConfig) => boolean;
    /** Its routes offered as tools of the MCP server of Tenshi (module mcp); none by default */
    mcpTools?: ModuleMcpTool[];
    /** Its prompts of the registry offered as MCP prompts (module mcp); none by default */
    mcpPrompts?: ModuleMcpPrompt[];
    /** 3.1.25: the data it opens to the reports (module reports), with who may read each one; none by default */
    datasets?: DatasetDefinition[];
}

/** A tenant entity with its column (the default "tenant_id" filled in) and, when declared, whose its rows are. */
export function tenantEntityOf(item: TenantEntity): { entity: ModuleEntity; column: string; ownedBy?: TenantRowOwner } {
    if (item !== null && typeof item === "object" && "entity" in item) {
        return { entity: item.entity, column: item.column ?? "tenant_id", ...(item.ownedBy ? { ownedBy: item.ownedBy } : {}) };
    }
    return { entity: item as ModuleEntity, column: "tenant_id" };
}

/** The columns an ownedBy names must be column names, and it must say one way (the error says which). */
function checkRowOwner(owner: TenantRowOwner | undefined, moduleName: string): void {
    if (owner === undefined) return;
    const where = `The module "${moduleName}": ownedBy of a tenant entity`;
    if (owner === null || typeof owner !== "object") throw new Error(`${where} must be an object`);
    const byAccount = owner.userColumn !== undefined;
    const byParent = owner.parent !== undefined;
    if (byAccount === byParent) throw new Error(`${where} says it one way: userColumn, or parent with its column`);
    const columns = [owner.userColumn, owner.column, owner.parentColumn, owner.billingColumn, owner.onlyWhen?.column]
        .filter(column => column !== undefined);
    if (byParent && owner.column === undefined) throw new Error(`${where} needs the column that points to its parent`);
    if (columns.some(column => typeof column !== "string" || !COLUMN_NAME.test(column))) {
        throw new Error(`${where} needs column names (letters, digits and "_")`);
    }
    if (owner.onlyWhen !== undefined && typeof owner.onlyWhen.equals !== "string") throw new Error(`${where}: onlyWhen needs a text in equals`);
}

/** A module name: lowercase letters, digits, "_" and "-", starting with a letter. */
export const MODULE_NAME = /^[a-z][a-z0-9_-]{0,59}$/;


function textList(value: unknown, what: string, moduleName: string): string[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some(item => typeof item !== "string" || item.trim() === "")) {
        throw new Error(`The module "${moduleName}": ${what} must be a list of texts`);
    }
    return [...value];
}

/** A text of 1 to [max] characters that is not only spaces. */
function isShortText(value: unknown, max: number): value is string {
    return typeof value === "string" && value.trim() !== "" && value.length <= max;
}

/** The MCP tools of a module, checked (a mistake stops the start with the name of the tool). */
function checkMcpTools(tools: unknown, moduleName: string): ModuleMcpTool[] {
    if (tools === undefined) return [];
    if (!Array.isArray(tools)) throw new Error(`The module "${moduleName}": mcpTools must be a list`);
    const names = new Set<string>();
    return tools.map((tool: any) => {
        const label = `The module "${moduleName}", MCP tool "${String(tool?.name ?? "").slice(0, 60)}"`;
        if (!MCP_TOOL_NAME.test(String(tool?.name ?? ""))) {
            throw new Error(`${label}: the name must be lowercase letters, digits and "_" (at most 48)`);
        }
        if (names.has(tool.name)) throw new Error(`${label}: the name is repeated`);
        names.add(tool.name);
        if (!isShortText(tool.description, 1000)) throw new Error(`${label}: it needs a description (at most 1000 characters)`);
        if (!MCP_OPERATION.test(String(tool.operation ?? ""))) {
            throw new Error(`${label}: operation must be "METHOD /path" of one of its routes (e.g. "POST /ai/chat")`);
        }
        if (!PERMISSION_KEY.test(String(tool.permission ?? ""))) {
            throw new Error(`${label}: it needs the permission the route checks (e.g. "ai.create")`);
        }
        if (tool.readOnly !== undefined && typeof tool.readOnly !== "boolean") throw new Error(`${label}: readOnly must be true or false`);
        if (tool.fixed !== undefined && (tool.fixed === null || typeof tool.fixed !== "object" || Array.isArray(tool.fixed))) {
            throw new Error(`${label}: fixed must be an object with the values the tool always sends`);
        }
        if (tool.hidden !== undefined && (!Array.isArray(tool.hidden) || (tool.hidden as unknown[]).some((key: unknown) => typeof key !== "string" || key === ""))) {
            throw new Error(`${label}: hidden must be a list of the keys of the answer to hide`);
        }
        if (tool.fields !== undefined && (!Array.isArray(tool.fields) || tool.fields.length === 0
            || (tool.fields as unknown[]).some((key: unknown) => typeof key !== "string" || key === ""))) {
            throw new Error(`${label}: fields must be a list of the keys of the answer the model reads`);
        }
        if (tool.arguments !== undefined && (tool.arguments === null || typeof tool.arguments !== "object" || Array.isArray(tool.arguments)
            || Object.values(tool.arguments).some(text => !isShortText(text, 300)))) {
            throw new Error(`${label}: arguments must be an object: the name of each argument and what it is (at most 300 characters)`);
        }
        for (const key of ["texts", "prepare", "card"] as const) {
            if (tool[key] !== undefined && typeof tool[key] !== "function") throw new Error(`${label}: ${key} must be a function`);
        }
        return Object.freeze({
            ...tool, fixed: tool.fixed ? Object.freeze({ ...tool.fixed }) : undefined, hidden: tool.hidden ? Object.freeze([...tool.hidden]) : undefined,
            fields: tool.fields ? Object.freeze([...tool.fields]) : undefined, arguments: tool.arguments ? Object.freeze({ ...tool.arguments }) : undefined,
        }) as ModuleMcpTool;
    });
}

/** The MCP prompts of a module, checked. */
function checkMcpPrompts(prompts: unknown, moduleName: string): ModuleMcpPrompt[] {
    if (prompts === undefined) return [];
    if (!Array.isArray(prompts)) throw new Error(`The module "${moduleName}": mcpPrompts must be a list`);
    return prompts.map((prompt: any) => {
        const label = `The module "${moduleName}", MCP prompt "${String(prompt?.key ?? "").slice(0, 60)}"`;
        if (!MCP_PROMPT_KEY.test(String(prompt?.key ?? ""))) throw new Error(`${label}: key must be a key of the registry of prompts`);
        if (!isShortText(prompt.description, 1000)) throw new Error(`${label}: it needs a description (at most 1000 characters)`);
        if (!PERMISSION_KEY.test(String(prompt.permission ?? ""))) throw new Error(`${label}: it needs a permission (e.g. "ai.create")`);
        return Object.freeze({ ...prompt }) as ModuleMcpPrompt;
    });
}

/**
 * Checks a module definition and returns it frozen. Throws with a clear message when something is
 * missing or badly written (at start, never in the middle of a request).
 */
export function defineModule(definition: TenshiModuleDefinition): Readonly<TenshiModuleDefinition> {
    if (!definition || typeof definition !== "object") {
        throw new Error("defineModule needs an object: defineModule({ name, version, description, ... })");
    }
    const name = String(definition.name ?? "");
    if (!MODULE_NAME.test(name)) {
        throw new Error(`The module name "${name.slice(0, 60)}" must be lowercase letters, digits, "_" or "-" (e.g. "payments")`);
    }
    if (typeof definition.version !== "string" || definition.version.trim() === "") {
        throw new Error(`The module "${name}" needs a version (e.g. "1.0.0")`);
    }
    if (typeof definition.description !== "string") {
        throw new Error(`The module "${name}" needs a description`);
    }
    const dependsOn = textList(definition.dependsOn, "dependsOn", name);
    if (dependsOn.includes(name)) {
        throw new Error(`The module "${name}" cannot depend on itself`);
    }
    for (const key of ["routes", "queueHandlers", "subscribers", "onLoad", "activeWhen", "seed", "seedDeclared"] as const) {
        if (definition[key] !== undefined && typeof definition[key] !== "function") {
            throw new Error(`The module "${name}": ${key} must be a function`);
        }
    }
    for (const job of definition.jobs ?? []) {
        if (!job || typeof job.name !== "string" || (typeof job.cron !== "string" && typeof job.cron !== "function") || typeof job.handler !== "function") {
            throw new Error(`The module "${name}": every job needs a name, a cron and a handler`);
        }
    }
    for (const permission of definition.permissions ?? []) {
        const legacy = typeof permission?.module === "string" && Array.isArray(permission.actions);
        const keyed = typeof permission?.key === "string" && PERMISSION_KEY.test(permission.key);
        if (!legacy && !keyed) {
            throw new Error(`The module "${name}": every permission needs a module and a list of actions, ` +
                `or a key such as "orders.refund" (lowercase words split by dots)`);
        }
        if (permission.scope !== undefined && permission.scope !== "platform" && permission.scope !== "organization") {
            throw new Error(`The module "${name}": the scope of a permission is "platform" or "organization"`);
        }
        for (const [language, text] of Object.entries(permission.texts ?? {})) {
            if (!isSupportedLanguage(language) || !isShortText(text?.name, 80) || (text.description !== undefined && !isShortText(text.description, 500))) {
                throw new Error(`The module "${name}": the texts of a permission are by language (${SUPPORTED_LANGUAGES.join(", ")}), each with a name (at most 80 characters) and an optional description (at most 500)`);
            }
        }
        if (permission.grantTo !== undefined &&
            (!Array.isArray(permission.grantTo) || permission.grantTo.some(role => role !== "admin" && role !== "client" && role !== "owner"))) {
            throw new Error(`The module "${name}": grantTo lists only "admin", "client" and "owner"`);
        }
        if (permission.grantOwn !== undefined &&
            (!Array.isArray(permission.grantOwn) || permission.grantOwn.some(role => role !== "admin" && role !== "client" && role !== "owner"))) {
            throw new Error(`The module "${name}": grantOwn lists only "admin", "client" and "owner"`);
        }
        if (permission.grantMembers !== undefined && typeof permission.grantMembers !== "boolean") {
            throw new Error(`The module "${name}": grantMembers is true or false`);
        }
        const area = permission.scope ?? ((definition.tenantEntities ?? []).length > 0 ? "organization" : "platform");
        if (permission.grantMembers === true && area !== "organization") {
            throw new Error(`The module "${name}": grantMembers is for the rows of a company (scope "organization"): a table that every company shares uses grantTo`);
        }
        const scoped = permission.key !== undefined ? permission.scoped === true : permission.scoped !== false;
        if ((permission.grantOwn ?? []).length > 0 && !scoped) {
            throw new Error(`The module "${name}": a permission with grantOwn must be scoped (it can be given for the rows of the user only)`);
        }
    }
    if (definition.personalEntities !== undefined && (!Array.isArray(definition.personalEntities) || definition.personalEntities.some(entity => !entity))) {
        throw new Error(`The module "${name}": personalEntities must be a list of entities`);
    }
    if (definition.tenantEntities !== undefined && !Array.isArray(definition.tenantEntities)) {
        throw new Error(`The module "${name}": tenantEntities must be a list of entities`);
    }
    const tenantEntities = (definition.tenantEntities ?? []).map(item => {
        const tenant = item ? tenantEntityOf(item) : null;
        if (tenant === null || !tenant.entity || !COLUMN_NAME.test(tenant.column)) {
            throw new Error(`The module "${name}": every tenant entity needs an entity and a column name such as "tenant_id"`);
        }
        checkRowOwner(tenant.ownedBy, name);
        return tenant;
    });
    const udcLists = checkUdcLists(definition.udcLists, name);
    const udcTypes = [...new Set([...textList(definition.udcTypes, "udcTypes", name), ...udcLists.map(list => list.type)])];
    const badType = udcTypes.find(type => !UDC_TYPE_NAME.test(type));
    if (badType !== undefined) {
        throw new Error(`The module "${name}": the UDC type "${badType.slice(0, 100)}" must be letters, digits or "_"`);
    }
    const mcpTools = checkMcpTools(definition.mcpTools, name);
    const mcpPrompts = checkMcpPrompts(definition.mcpPrompts, name);
    for (const dataset of definition.datasets ?? []) checkDataset(dataset);
    return Object.freeze({
        ...definition,
        ...checkPlanOptions(definition, name),
        name,
        dependsOn,
        udcTypes,
        udcLists,
        mcpTools,
        mcpPrompts,
        datasets: [...(definition.datasets ?? [])],
        auditedActions: textList(definition.auditedActions, "auditedActions", name),
        migrations: textList(definition.migrations, "migrations", name),
        tables: textList(definition.tables, "tables", name),
        entities: [...(definition.entities ?? [])],
        tenantEntities,
        personalEntities: [...(definition.personalEntities ?? [])],
        openRoutes: checkOpenRoutes(definition.openRoutes, name),
        enabledByDefault: definition.core === true ? true : definition.enabledByDefault === true,
    });
}
