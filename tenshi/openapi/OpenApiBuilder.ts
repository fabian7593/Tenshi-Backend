import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { ModuleRegistry, moduleRegistry } from "tenshi/modules/ModuleRegistry";
import { entryMatchesPattern } from "tenshi/middlewares/PublicRoutes";
import { ConstFunctions } from "tenshi/consts/Const";
import { apiDocsOf, fieldsOf, resourceNames } from "tenshi/openapi/EntitySchema";
import { regexFieldSchema } from "tenshi/openapi/RegexSchema";
import { listQueryParameters } from "tenshi/generics/ListQuery";
import { envelopeExample, exampleOf } from "tenshi/openapi/Examples";
import { collectRoutes, DocumentedRoute } from "tenshi/openapi/RouteCollector";
import { usedNamedSchemas } from "tenshi/openapi/NamedSchemas";
import { FIELD_ERROR_CODES } from "tenshi/errors/FieldErrors";
import { JsonSchema, RouteRegistry, routeRegistry } from "tenshi/openapi/RouteRegistry";

/*
    The OpenAPI 3.1 document of the application, built from the routes the modules mount (the registry
    of RouteRegistry.ts) and what each route declares. Nothing about the API is written by hand:
    npm run openapi writes it to openapi.json, GET /openapi.json serves it, and Postman and the
    TypeScript client are generated from it.
*/

// The statuses of the answers (the same file the routes answer from)
const statusResponse: Record<string, { name: string; httpStatus: number }> = require("tenshi/data/json/statusResponse.json");

export interface OpenApiDocument {
    openapi: string;
    info: Record<string, any>;
    servers: Array<Record<string, any>>;
    tags: Array<{ name: string; description: string }>;
    paths: Record<string, Record<string, any>>;
    components: Record<string, any>;
}

/** The order the methods of one path are written in. */
const METHOD_ORDER = ["get", "post", "put", "patch", "delete", "head", "options"];

/** "/payments/:id/refund" -> "/payments/{id}/refund" */
export function openApiPath(path: string): string {
    return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

/** The words of a route as an identifier: ("get", "/payments/:id") -> "getPaymentsById". */
export function operationIdOf(method: string, path: string): string {
    const words = `${method}/${path.replace(/:([A-Za-z0-9_]+)/g, "by/$1")}`.split(/[^A-Za-z0-9]+/).filter(Boolean);
    return words.map((word, index) => {
        return index === 0 ? word.toLowerCase() : word.charAt(0).toUpperCase() + word.slice(1);
    }).join("");
}

//*************************************** */
//   The answers of statusResponse.json
//*************************************** */

/** The HTTP codes of statusResponse.json (but 200) with the names of the statuses that answer them. */
function errorStatuses(): Array<{ code: number; names: string[] }> {
    const byCode = new Map<number, Set<string>>();
    for (const status of Object.values(statusResponse as Record<string, { name: string; httpStatus: number }>)) {
        if (status.httpStatus === 200) continue;
        byCode.set(status.httpStatus, (byCode.get(status.httpStatus) ?? new Set()).add(status.name));
    }
    return [...byCode.entries()].sort((a, b) => a[0] - b[0]).map(([code, names]) => ({ code, names: [...names] }));
}

const ENVELOPE_ERROR: JsonSchema = {
    type: "object",
    required: ["status", "data", "info"],
    properties: {
        status: { $ref: "#/components/schemas/ApiStatus" },
        // A text (the reference of a server error), null, or ApiErrorData: { reason } for a rule, { errors } for a validation
        data: { anyOf: [{ $ref: "#/components/schemas/ApiErrorData" }, { type: "string" }, { type: "null" }] },
        // English, for developers: a client never shows it, it reads data.reason and data.errors
        info: { type: ["string", "null"] },
    },
};

/** The stable codes of a field error (tenshi/errors/FieldErrors.ts). */
const FIELD_ERROR_SCHEMA: JsonSchema = {
    type: "object",
    required: ["field", "code"],
    properties: {
        field: { type: "string", description: "The name of the field in the request. A technical name: the client shows its own label, never this name" },
        code: { type: "string", enum: [...FIELD_ERROR_CODES], description: "A stable code: the client writes its own text in each language" },
        params: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] }, description: "The facts for the text: max, min..." },
    },
};

/** What the data of an error may carry: the code of a rule (reason) and the codes of a validation (errors). */
const ERROR_DATA_SCHEMA: JsonSchema = {
    type: "object",
    properties: {
        reason: { type: "string", description: "The stable code of a business rule that refused the request (invitation_used, last_owner...). Every 402 and every 429 of a quota or a rate limit has one: insufficient_credits (buy credits), quota_exceeded (402: change plan; 429: wait), rate_limited and provider_rate_limited (wait), seats_limit (change plan, or buy seats when per_seat is true), feature_not_in_plan, client_workspaces_limit (change plan)" },
        metric: { type: "string", description: "The quota that was spent (reason quota_exceeded, seats_limit, client_workspaces_limit)" },
        limit: { type: ["integer", "null"], description: "The limit of that quota in the plan" },
        resets_at: { type: ["string", "null"], format: "date-time", description: "When the quota starts again (reason quota_exceeded); null when it never resets" },
        action: { type: "string", description: "Reason insufficient_credits on a route that charges an action: its code (GET /me/credits/prices)" },
        credits: { type: ["integer", "null"], description: "Reason insufficient_credits on such a route: what the action costs" },
        available: { type: ["integer", "null"], description: "Reason insufficient_credits on such a route: what the owner has available" },
        per_seat: { type: "boolean", description: "Reason seats_limit: the plan is paid per seat, so more seats can be bought without changing it (POST /me/subscription/seats)" },
        errors: { type: "array", items: { $ref: "#/components/schemas/FieldError" }, description: "One entry per field that is wrong, for a validation" },
    },
    additionalProperties: true,
};

function baseComponents(): Record<string, any> {
    const responses: Record<string, any> = {};
    for (const { code, names } of errorStatuses()) {
        const first = Object.values(statusResponse as Record<string, { name: string; httpStatus: number; id?: number }>).find(status => status.httpStatus === code);
        responses[`Error${code}`] = {
            description: names.join(" / "),
            content: { "application/json": { schema: ENVELOPE_ERROR, example: {
                status: { id: first?.id ?? code, message: names[0], http_code: code }, data: null, info: names[0],
            } } },
        };
    }
    return {
        securitySchemes: {
            bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "The access token of POST /auth/login" },
            apiKeyAuth: { type: "apiKey", in: "header", name: "x-api-key", description: "SERVER.SECRET_API_KEY (when SERVER.VALIDATE_API_KEY is on)" },
        },
        schemas: {
            ApiStatus: {
                type: "object",
                required: ["id", "message", "http_code"],
                properties: { id: { type: "integer" }, message: { type: "string" }, http_code: { type: "integer" } },
            },
            FieldError: FIELD_ERROR_SCHEMA,
            ApiErrorData: ERROR_DATA_SCHEMA,
            Pagination: {
                type: "object",
                required: ["total", "page", "size", "total_pages"],
                properties: {
                    total: { type: "integer" }, page: { type: "integer" }, size: { type: "integer" }, total_pages: { type: "integer" },
                },
            },
        },
        responses,
    };
}

//*************************************** */
//   One operation
//*************************************** */

/** What the builder needs from the configuration. */
interface BuildContext {
    config: AppConfig;
    schemas: Record<string, JsonSchema>;
    usedIds: Set<string>;
    /** The modules of the application: they say whose the rows of each table are */
    modules: ModuleRegistry;
    /** The modules mounted before the security middlewares (health): no JWT and no API key */
    openModules: Set<string>;
    /** By operation: the example of the "data" the route declared, and whether the answer has a pagination block */
    responseExamples: Map<string, { data: unknown; paged: boolean }>;
}

const ANY_OBJECT: JsonSchema = { type: "object", additionalProperties: true };

/** Whose the rows of [entity] are ("organization", "person" or both), or null when they are of the whole application: a web knows from it where a screen belongs. */
function rowsOf(entity: Function, modules: ModuleRegistry): string | null {
    const organization = modules.tenantEntities().some(item => item.entity === entity);
    const person = modules.personalEntities().some(item => item === entity);
    if (organization) return person ? "organization_person" : "organization";
    return person ? "person" : null;
}

/** The schema of the answer entity of [route] (named in components), or {} when the route has no DTO. */
function entityResponseSchema(route: DocumentedRoute, context: BuildContext): JsonSchema {
    if (route.entity === null) return {};
    const name = route.entity.name;
    if (!context.schemas[name]) {
        const known = fieldsOf(route.entity);
        const computed = apiDocsOf(route.entity)?.computed ?? {};
        const names = route.responseFields ?? [...known.keys()];
        const called = resourceNames(route.entity);
        const rows = rowsOf(route.entity, context.modules);
        context.schemas[name] = {
            // What a person calls it: a web titles its list with the plural
            type: "object", title: called.one, "x-title-plural": called.many, ...(rows === null ? {} : { "x-rows": rows }),
            properties: Object.fromEntries(names.map(field => [field, known.get(field)?.schema ?? computed[field] ?? {}])),
        };
    }
    return { $ref: `#/components/schemas/${name}` };
}

/** The input schema of an entity ("<Entity>Input"): the union of the fields its routes read. */
function entityInputSchema(route: DocumentedRoute, context: BuildContext): JsonSchema {
    // The edit body of an entity that declares editExcludes (fields read only after creating) is its own schema
    const excludes = ["put", "patch"].includes(route.method) ? (apiDocsOf(route.entity!)?.editExcludes ?? []) : [];
    const name = `${route.entity!.name}${excludes.length > 0 ? "EditInput" : "Input"}`;
    const known = fieldsOf(route.entity!);
    const existing = context.schemas[name] ?? { type: "object", properties: {} };
    for (const field of route.bodyFields.filter(item => !excludes.includes(item))) {
        const base = known.get(field)?.schema ?? {};
        const rule = route.regexFields[field];
        // The routes share this schema: a field keeps the rule that one of them gives it
        existing.properties[field] = rule !== undefined ? regexFieldSchema(rule, base) : (existing.properties[field]?.pattern !== undefined ? existing.properties[field] : base);
    }
    context.schemas[name] = existing;
    return { $ref: `#/components/schemas/${name}` };
}

/** The body of a route that writes. */
function requestBodyOf(route: DocumentedRoute, context: BuildContext): Record<string, any> | null {
    if (!["post", "put", "patch"].includes(route.method)) return null;
    const description = route.description;
    if (description?.noBody === true) return null;
    let schema: JsonSchema;
    if (description?.body) {
        schema = description.body;
    } else if (route.entity !== null && route.bodyFields.length > 0) {
        const item = entityInputSchema(route, context);
        const withRequired = route.requiredFields.length > 0
            ? { allOf: [item, { type: "object", required: route.requiredFields }] } : item;
        const idsSchema: JsonSchema = { type: "array", items: { type: ["string", "integer"] } };
        if (route.bodyShape === "list") schema = { type: "array", items: withRequired };
        else if (route.bodyShape === "ids") schema = { type: "object", required: ["ids"], properties: { ids: idsSchema } };
        else if (route.bodyShape === "ids_and_fields") schema = { allOf: [item, { type: "object", required: ["ids"], properties: { ids: idsSchema } }] };
        else schema = withRequired;
    } else if (route.bodyFields.length > 0) {
        schema = {
            type: "object",
            properties: Object.fromEntries(route.bodyFields.map(field => [field, route.regexFields[field] !== undefined ? regexFieldSchema(route.regexFields[field], { type: "string" }) : {}])),
            ...(route.requiredFields.length > 0 ? { required: route.requiredFields } : {}),
        };
    } else if (description?.contentType !== undefined && description.contentType !== "application/json" && description.contentType !== "multipart/form-data") {
        // A body that is the bytes themselves (the parts of a tus upload)
        schema = { type: "string", format: "binary" };
    } else {
        schema = ANY_OBJECT;
    }
    // A form with a file: the fields of the DTO and the file itself
    if (description?.contentType === "multipart/form-data" && !description.body) {
        schema = { allOf: [schema, { type: "object", properties: { file: { type: "string", format: "binary" } } }] };
    }
    const content: Record<string, any> = { schema };
    if (description?.example !== undefined) content.example = description.example;
    return {
        required: route.requiredFields.length > 0 || route.bodyFields.length > 0 || description?.body !== undefined,
        content: { [description?.contentType ?? "application/json"]: content },
    };
}

/** The parameters (path and query) of a route. */
function parametersOf(route: DocumentedRoute, context: BuildContext): Array<Record<string, any>> {
    const parameters: Array<Record<string, any>> = route.pathParams.map(name => ({
        name, in: "path", required: true, schema: route.description?.path?.[name] ?? { type: "string" },
    }));
    const query = new Map<string, { schema: JsonSchema; required: boolean }>();
    const addPages = () => {
        query.set("page", { schema: { type: "integer", minimum: 1, default: context.config.HTTP_REQUEST.PAGE_OFFSET }, required: false });
        query.set("size", { schema: { type: "integer", minimum: 1, maximum: context.config.SERVER.MAX_PAGE_SIZE, default: context.config.HTTP_REQUEST.PAGE_SIZE }, required: false });
    };
    if (route.idInQuery) query.set("id", { schema: { type: ["string", "integer"] }, required: true });
    if (route.paged) addPages();
    // What the route read from the query when it was built (filters)
    for (const field of route.queryFields) {
        if (!query.has(field) && !route.pathParams.includes(field)) query.set(field, { schema: { type: "string" }, required: false });
    }
    // describe() replaces what the probe found
    if (route.description?.query) {
        query.clear();
        const requiredNames = route.description.queryRequired ?? [];
        // A name of the path is documented there only (describe({ path })): asking for it twice confuses a generated client
        for (const [field, schema] of Object.entries(route.description.query)) {
            if (!route.pathParams.includes(field)) query.set(field, { schema, required: requiredNames.includes(field) });
        }
        if (route.paged) addPages();
    }
    // The list convention the route allows: sort, order, q and its filters (tenshi/generics/ListQuery.ts). Only a GET reads
    // them: a router that gives every handler its list (the invitations) never documents filters on POST, PUT or DELETE
    if (route.listSpec !== null && route.method.toLowerCase() === "get") {
        for (const [field, schema] of Object.entries(listQueryParameters(route.listSpec))) query.set(field, { schema, required: false });
    }
    for (const [name, { schema, required }] of query) {
        parameters.push({ name, in: "query", required, schema });
    }
    for (const [name, header] of Object.entries(route.description?.headers ?? {})) {
        parameters.push({
            name, in: "header", required: header.required !== false, schema: header.schema ?? { type: "string" },
            ...(header.description ? { description: header.description } : {}),
            ...(header.example ? { example: header.example } : {}),
        });
    }
    return parameters;
}

/** The security requirement of a route: JWT and API key unless the configuration makes them public. */
function securityOf(route: DocumentedRoute, config: AppConfig, context: BuildContext): Array<Record<string, string[]>> {
    if (context.openModules.has(route.module)) return [];
    const needsJwt = !config.HTTP_REQUEST.REQUEST_WITHOUT_JWT.some(entry => entryMatchesPattern(entry, route.path));
    const needsKey = config.SERVER.VALIDATE_API_KEY === true
        && !config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY.some(entry => entryMatchesPattern(entry, route.path));
    const requirement: Record<string, string[]> = {};
    if (needsJwt) requirement.bearerAuth = [];
    if (needsKey) requirement.apiKeyAuth = [];
    return Object.keys(requirement).length > 0 ? [requirement] : [];
}

/** The answers of an operation: 200 with the envelope of Tenshi, and the errors it can give. */
function responsesOf(route: DocumentedRoute, secured: boolean, hasParameters: boolean, hasBody: boolean, context: BuildContext): Record<string, any> {
    let data: JsonSchema = route.description?.response ?? {};
    if (!route.description?.response && route.entity !== null) {
        const item = entityResponseSchema(route, context);
        data = route.action === ConstFunctions.GET_ALL ? { type: "array", items: item } : item;
    }
    const success: JsonSchema = {
        type: "object",
        required: ["status", "data"],
        properties: {
            status: { $ref: "#/components/schemas/ApiStatus" },
            data,
            info: { type: ["string", "null"] },
            ...(route.paged ? { pagination: { $ref: "#/components/schemas/Pagination" } } : {}),
        },
    };
    const fileType = route.description?.responseContentType;
    const responses: Record<string, any> = {
        "200": fileType
            ? { description: "The file", content: { [fileType]: { schema: { type: "string", format: "binary" } } } }
            : { description: "Success", content: { "application/json": { schema: success } } },
    };
    const add = (code: number) => { responses[String(code)] = { $ref: `#/components/responses/Error${code}` }; };
    if (hasParameters || hasBody) add(400);
    if (secured) add(401);
    if (route.permission !== null || route.roleModule !== null) add(403);
    if (route.pathParams.length > 0 || route.idInQuery) add(404);
    if (route.credits !== null || route.creditAction !== null || route.planLimit !== null) add(402);
    for (const code of route.description?.errors ?? []) add(code);
    add(429);
    add(500);
    return Object.fromEntries(Object.entries(responses).sort((a, b) => Number(a[0]) - Number(b[0])));
}

/** The summary of each route of the generic controller, with the names of its resource. */
const GENERIC_SUMMARIES: Readonly<Record<string, (one: string, many: string) => string>> = {
    get: one => `Get one ${one} by its id`,
    get_by_code: one => `Get one ${one} by its code`,
    get_by_filters: (_one, many) => `Find ${many} by filters`,
    get_all: (_one, many) => `List the ${many}`,
    add: one => `Create a new ${one}`,
    add_multiple: (_one, many) => `Create several ${many}`,
    edit: one => `Edit one ${one}`,
    edit_multiple: (_one, many) => `Edit several ${many}, each with its changes`,
    edit_multiple_by_ids: (_one, many) => `Edit several ${many} with the same changes`,
    delete: one => `Delete one ${one}`,
    delete_multiple: (_one, many) => `Delete several ${many}`,
};

function summaryOf(route: DocumentedRoute): string {
    if (route.description?.summary) return route.description.summary;
    const generic = GENERIC_SUMMARIES[/^\/[^/]+\/(\w+)$/.exec(route.path)?.[1] ?? ""];
    if (generic !== undefined && route.entity !== null) {
        const inSentence = (name: string) => /^[A-Z]{2}/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1);
        const { one, many } = resourceNames(route.entity);
        return generic(inSentence(one), inSentence(many));
    }
    return `${route.method.toUpperCase()} ${openApiPath(route.path)}`;
}

function operationOf(route: DocumentedRoute, context: BuildContext): Record<string, any> {
    const security = securityOf(route, context.config, context);
    const parameters = parametersOf(route, context);
    const requestBody = requestBodyOf(route, context);

    const baseId = operationIdOf(route.method, route.path);
    let operationId = baseId;
    for (let count = 2; context.usedIds.has(operationId); count++) {
        operationId = `${baseId}${count}`;
    }
    context.usedIds.add(operationId);

    const operation: Record<string, any> = {
        operationId,
        summary: summaryOf(route),
        tags: [route.module],
    };
    if (route.description?.description) operation.description = route.description.description;
    if (route.description?.deprecated === true) operation.deprecated = true;
    if (parameters.length > 0) operation.parameters = parameters;
    if (requestBody !== null) operation.requestBody = requestBody;
    operation.security = security;
    operation.responses = responsesOf(route, security.length > 0, parameters.length > 0, requestBody !== null, context);
    if (route.permission !== null) operation["x-permission"] = route.permission;
    if (route.roleModule !== null) operation["x-role-module"] = route.roleModule;
    if (route.credits !== null) operation["x-ai-credits"] = route.credits;
    if (route.creditAction !== null) operation["x-credit-action"] = route.creditAction;
    if (route.planLimit !== null) operation["x-plan-limit"] = route.planLimit;
    if (route.transactional) operation["x-transactional"] = true;
    // What the route says its answer looks like (describe({ responseExample })); the rest of the examples are made at the end
    context.responseExamples.set(operationId, { data: route.description?.responseExample, paged: route.paged });
    return operation;
}

//*************************************** */
//   Examples (every operation has one of its request and one of its answer)
//*************************************** */

/**
 * Gives every operation an example of its body (when it has one) and of its 200 answer: the one the route declared, else
 * made from the schemas (tenshi/openapi/Examples.ts). The mock backend of a web and the contract tests read them.
 */
function addExamples(paths: Record<string, Record<string, any>>, schemas: Record<string, JsonSchema>,
                     declared: Map<string, { data: unknown; paged: boolean }>): void {
    const lookup = (name: string) => schemas[name];
    for (const operations of Object.values(paths)) {
        for (const operation of Object.values(operations)) {
            for (const media of Object.values<any>(operation.requestBody?.content ?? {})) {
                if (media.example === undefined) media.example = exampleOf(lookup, media.schema);
            }
            const answer = operation.responses?.["200"]?.content?.["application/json"];
            if (answer && answer.example === undefined) {
                const known = declared.get(operation.operationId);
                const data = known?.data !== undefined ? known.data : exampleOf(lookup, answer.schema?.properties?.data);
                answer.example = envelopeExample(data, String(operation.summary ?? "Success"), known?.paged === true);
            }
        }
    }
}

//*************************************** */
//   The document
//*************************************** */

export interface BuildOptions {
    /** The modules to document (default: every module that claimed routers) */
    modules?: string[];
    config?: AppConfig;
    registry?: RouteRegistry;
    modulesRegistry?: ModuleRegistry;
}

/** The OpenAPI document of the routes of [options.modules]. */
export async function buildOpenApiDocument(options: BuildOptions = {}): Promise<OpenApiDocument> {
    const config = options.config ?? ConfigManager.getInstance().getConfig();
    const registry = options.registry ?? routeRegistry;
    const modules = options.modulesRegistry ?? moduleRegistry;
    const names = options.modules ?? registry.claimedModules();
    const routes = await collectRoutes(registry.routes(names));

    const context: BuildContext = {
        config, schemas: {}, usedIds: new Set(), modules, responseExamples: new Map(),
        openModules: new Set(modules.list().filter(definition => definition.mountsBeforeSecurity).map(definition => definition.name)),
    };
    const paths: Record<string, Record<string, any>> = {};
    const sorted = [...routes].sort((a, b) => a.path.localeCompare(b.path)
        || METHOD_ORDER.indexOf(a.method) - METHOD_ORDER.indexOf(b.method));
    for (const route of sorted) {
        const path = openApiPath(route.path);
        (paths[path] ??= {})[route.method] = operationOf(route, context);
    }

    const components = baseComponents();
    for (const name of Object.keys(context.schemas).sort()) {
        components.schemas[name] = context.schemas[name];
    }
    // The schemas written by hand (namedSchema) that some route points to
    for (const [name, schema] of Object.entries(usedNamedSchemas(paths, components.schemas))) {
        components.schemas[name] = schema;
    }    addExamples(paths, components.schemas, context.responseExamples);

    const settings = config.OPENAPI;
    return {
        openapi: "3.1.0",
        info: {
            title: settings.TITLE !== "" ? settings.TITLE : `${config.COMPANY.NAME} API`,
            version: settings.VERSION,
            ...(settings.DESCRIPTION !== "" ? { description: settings.DESCRIPTION } : {}),
        },
        servers: [{ url: String(config.COMPANY.BACKEND_HOST).replace(/\/+$/, "") }],
        tags: names.filter(name => routes.some(route => route.module === name)).map(name => ({
            name,
            description: modules.get(name)?.description ?? "",
        })),
        paths,
        components,
    };
}
