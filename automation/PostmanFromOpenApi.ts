/*
    The Postman collection and its environment, generated from the OpenAPI document (npm run postman).
    The collection is never written by hand: every operation of the document is a request, in a folder
    per module, so it cannot fall behind the API. What cannot be known from the routes lives in
    automation/postman-scenarios.json (scripts that save the token, requests that run 10 times at
    once...): the generator adds it.
*/

type Json = Record<string, any>;

/** The changes a scenario makes to the request generated for one operation. */
export interface OperationScenario {
    name?: string;
    description?: string;
    /** The body: an object (written as JSON) or the text itself */
    body?: unknown;
    headers?: Record<string, string>;
    /** Lines of the "Tests" script of the request */
    test?: string[];
    /** Lines of the "Pre-request" script of the request */
    prerequest?: string[];
}

/** A request of a scenario folder: it must land on an operation of the document. */
export interface ScenarioRequest extends OperationScenario {
    name: string;
    method: string;
    /** The path with {{variables}} ("/payments/{{payment_id}}/refund") */
    path: string;
    query?: Record<string, string>;
}

export interface ScenarioFolder {
    name: string;
    description?: string;
    items?: ScenarioRequest[];
    folders?: ScenarioFolder[];
}

export interface PostmanScenarios {
    /** The variables the scenarios use, with their default value */
    variables?: Record<string, string>;
    /** Changes to generated requests, by "METHOD /path/{param}" of the document */
    operations?: Record<string, OperationScenario>;
    folders?: ScenarioFolder[];
}

export interface PostmanFiles {
    collection: Json;
    environment: Json;
}

/** The variables the environment sets (the deployment): the address and the keys. The collection has the rest. */
const ENVIRONMENT_VARIABLES: Array<{ key: string; value: string; secret: boolean }> = [
    { key: "host", value: "", secret: false },
    { key: "secret_api_key", value: "", secret: true },
    { key: "super_admin_email", value: "", secret: false },
    { key: "super_admin_password", value: "", secret: true },
];

const ID = "5ab3d3e0-f5b6-41cf-839a-a02f1962620e";
const ENVIRONMENT_ID = "0f8d3c52-8f37-4f31-9a55-6f3c2f2d1b0e";

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

/** "payments" -> "payment", "udc" -> "udc" */
function singular(word: string): string {
    return word.endsWith("s") && word.length > 3 ? word.slice(0, -1) : word;
}

/** "registerToken" -> "register_token", "Idempotency-Key" -> "idempotency_key" */
function snake(name: string): string {
    return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[^A-Za-z0-9]+/g, "_").toLowerCase();
}

/** The Postman variable of a path parameter: "id" in /payments/{id} is payment_id; "registerToken" is register_token. */
export function pathVariable(path: string, param: string): string {
    if (param !== "id") return snake(param);
    const before = path.split("/").filter(Boolean);
    const index = before.indexOf(`{${param}}`);
    const owner = index > 0 ? before[index - 1] : "item";
    return `${snake(singular(owner.replace(/^(me|users)$/i, "user")))}_id`;
}

/** The variable of the "id" of a generic CRUD route: /udc/get -> udc_id. */
function queryIdVariable(path: string): string {
    const first = path.split("/").filter(Boolean)[0] ?? "item";
    return `${snake(singular(first))}_id`;
}

//*************************************** */
//   Examples from a schema
//*************************************** */

function resolve(document: Json, schema: Json | undefined): Json {
    if (schema && typeof schema.$ref === "string") {
        const name = schema.$ref.split("/").pop() as string;
        return document.components?.schemas?.[name] ?? {};
    }
    return schema ?? {};
}

/** Merges allOf into one object schema. */
function flatten(document: Json, schema: Json | undefined, depth = 0): Json {
    const base = resolve(document, schema);
    if (!Array.isArray(base.allOf) || depth > 5) return base;
    const merged: Json = { type: "object", properties: {}, required: [] };
    for (const part of base.allOf) {
        const flat = flatten(document, part, depth + 1);
        Object.assign(merged.properties, flat.properties ?? {});
        merged.required.push(...(flat.required ?? []));
    }
    return merged;
}

/** An example value for [schema]: texts are "<field>" so it is clear what to fill in. */
export function exampleOf(document: Json, schema: Json | undefined, field = "value", depth = 0): unknown {
    const flat = flatten(document, schema);
    if (flat.example !== undefined) return flat.example;
    if (depth > 4) return null;
    const type = Array.isArray(flat.type) ? flat.type.find((item: string) => item !== "null") : flat.type;
    if (type === "object" || flat.properties) {
        return Object.fromEntries(Object.entries<Json>(flat.properties ?? {}).map(([key, value]) => [key, exampleOf(document, value, key, depth + 1)]));
    }
    if (type === "array") return [exampleOf(document, flat.items, field, depth + 1)];
    if (type === "integer" || type === "number") return 0;
    if (type === "boolean") return false;
    if (type === "string") return flat.format === "date-time" ? "2026-01-01T00:00:00.000Z" : flat.format === "date" ? "2026-01-01" : `<${field}>`;
    return null;
}

//*************************************** */
//   Requests
//*************************************** */

function scriptEvent(listen: "test" | "prerequest", lines: string[] | undefined): Json[] {
    return lines && lines.length > 0 ? [{ listen, script: { type: "text/javascript", exec: lines } }] : [];
}

interface RequestSource extends OperationScenario {
    name: string;
    method: string;
    /** {{variables}} already in place */
    path: string;
    query: Array<{ key: string; value: string; disabled?: boolean }>;
    headers: Record<string, string>;
    body: { mode: "raw"; text: string } | { mode: "formdata"; fields: Array<{ key: string; type: "text" | "file"; value: string }> } | null;
    description?: string;
}

function toRequest(source: RequestSource): Json {
    const enabled = source.query.filter(item => !item.disabled);
    const raw = `{{host}}${source.path}${enabled.length > 0 ? "?" + enabled.map(item => `${item.key}=${item.value}`).join("&") : ""}`;
    const request: Json = {
        method: source.method.toUpperCase(),
        header: Object.entries(source.headers).map(([key, value]) => ({ key, value, type: "text" })),
        url: {
            raw,
            host: ["{{host}}"],
            path: source.path.split("/").filter(Boolean),
            ...(source.query.length > 0 ? { query: source.query } : {}),
        },
    };
    if (source.body?.mode === "raw") {
        request.body = { mode: "raw", raw: source.body.text, options: { raw: { language: "json" } } };
    } else if (source.body?.mode === "formdata") {
        request.body = { mode: "formdata", formdata: source.body.fields };
    }
    if (source.description) request.description = source.description;
    const item: Json = { name: source.name, request, response: [] };
    const events = [...scriptEvent("prerequest", source.prerequest), ...scriptEvent("test", source.test)];
    if (events.length > 0) item.event = events;
    return item;
}

function bodyText(body: unknown): string {
    return typeof body === "string" ? body : JSON.stringify(body, null, 4);
}

/** The request generated for one operation of the document. */
function operationRequest(document: Json, path: string, method: string, operation: Json, usedVariables: Set<string>): RequestSource {
    let urlPath = path.replace(/\{([^}]+)\}/g, (_match, param: string) => {
        const variable = pathVariable(path, param);
        usedVariables.add(variable);
        return `{{${variable}}}`;
    });
    const query: RequestSource["query"] = [];
    for (const parameter of operation.parameters ?? []) {
        if (parameter.in !== "query") continue;
        if (parameter.required) {
            const variable = parameter.name === "id" ? queryIdVariable(path) : snake(parameter.name);
            usedVariables.add(variable);
            query.push({ key: parameter.name, value: `{{${variable}}}` });
        } else {
            query.push({ key: parameter.name, value: "", disabled: true });
        }
    }
    const headers: Record<string, string> = {};
    const security = (operation.security ?? [])[0] ?? {};
    if (security.bearerAuth) headers.Authorization = "Bearer {{auth_jwt}}";
    if (security.apiKeyAuth) headers["x-api-key"] = "{{secret_api_key}}";
    for (const parameter of operation.parameters ?? []) {
        if (parameter.in !== "header") continue;
        const variable = snake(parameter.name);
        usedVariables.add(variable);
        headers[parameter.name] = parameter.example ?? `{{${variable}}}`;
    }

    let body: RequestSource["body"] = null;
    const content = operation.requestBody?.content ?? {};
    if (content["multipart/form-data"]) {
        const schema = flatten(document, content["multipart/form-data"].schema);
        body = {
            mode: "formdata",
            fields: Object.entries<Json>(schema.properties ?? {}).map(([key, value]) => (
                value.format === "binary" ? { key, type: "file" as const, value: "" } : { key, type: "text" as const, value: String(exampleOf(document, value, key)) }
            )),
        };
    } else if (content["application/json"]) {
        const media = content["application/json"];
        body = { mode: "raw", text: bodyText(media.example ?? exampleOf(document, media.schema)) };
    }
    urlPath = urlPath || "/";
    return {
        name: operation.summary ?? `${method.toUpperCase()} ${path}`,
        method, path: urlPath, query, headers, body,
        description: operation.description,
    };
}

/** Applies a scenario to a generated request. */
function withScenario(source: RequestSource, scenario: OperationScenario | undefined): RequestSource {
    if (!scenario) return source;
    return {
        ...source,
        name: scenario.name ?? source.name,
        description: scenario.description ?? source.description,
        headers: { ...source.headers, ...(scenario.headers ?? {}) },
        body: scenario.body !== undefined ? { mode: "raw", text: bodyText(scenario.body) } : source.body,
        test: scenario.test,
        prerequest: scenario.prerequest,
    };
}

function folderFromScenario(folder: ScenarioFolder, authHeaders: Record<string, string>, used: Set<string>): Json {
    const items: Json[] = [
        ...(folder.items ?? []).map(item => {
            const variablesInPath = [...item.path.matchAll(/\{\{([^}]+)\}\}/g)].map(match => match[1]);
            variablesInPath.forEach(variable => used.add(variable));
            const headers = { ...authHeaders, ...(item.headers ?? {}) };
            return toRequest({
                ...item,
                headers,
                query: Object.entries(item.query ?? {}).map(([key, value]) => ({ key, value })),
                body: item.body !== undefined ? { mode: "raw", text: bodyText(item.body) } : null,
            });
        }),
        ...(folder.folders ?? []).map(child => folderFromScenario(child, authHeaders, used)),
    ];
    return { name: folder.name, ...(folder.description ? { description: folder.description } : {}), item: items };
}

/** The Postman collection (v2.1) and environment of [document]. */
export function postmanFromOpenApi(document: Json, scenarios: PostmanScenarios = {}): PostmanFiles {
    const used = new Set<string>(["host", "secret_api_key", "auth_jwt", "refresh_token"]);
    const folders = new Map<string, Json[]>();
    for (const [path, operations] of Object.entries<Json>(document.paths ?? {})) {
        for (const method of METHODS.filter(name => operations[name])) {
            const operation = operations[method];
            const source = withScenario(operationRequest(document, path, method, operation, used),
                scenarios.operations?.[`${method.toUpperCase()} ${path}`]);
            const tag = (operation.tags ?? ["api"])[0];
            if (!folders.has(tag)) folders.set(tag, []);
            folders.get(tag)!.push(toRequest(source));
        }
    }
    const authHeaders = { Authorization: "Bearer {{auth_jwt}}", "x-api-key": "{{secret_api_key}}" };
    const items: Json[] = [...folders.entries()].map(([name, requests]) => ({
        name,
        description: (document.tags ?? []).find((tag: Json) => tag.name === name)?.description ?? "",
        item: requests,
    }));
    if ((scenarios.folders ?? []).length > 0) {
        items.push({
            name: "Scenarios",
            description: "Requests that check a behavior (made from automation/postman-scenarios.json)",
            item: scenarios.folders!.map(folder => folderFromScenario(folder, authHeaders, used)),
        });
    }

    const host = String(document.servers?.[0]?.url ?? "http://localhost:3000");
    const defaults: Record<string, string> = { host, ...(scenarios.variables ?? {}) };
    Object.keys(scenarios.variables ?? {}).forEach(variable => used.add(variable));
    const variable = (key: string) => ({ key, value: defaults[key] ?? "" });

    return {
        collection: {
            info: {
                _postman_id: ID,
                name: document.info?.title ?? "API",
                schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
                description: `${document.info?.description ?? ""}\n\nGenerated from openapi.json (npm run postman): do not edit it by hand. ` +
                    "Import Tenshi.postman_environment.json too and select it; log in with POST /auth/login and the tokens are saved in {{auth_jwt}} and {{refresh_token}}. " +
                    "No real data is stored in this file.",
            },
            item: items,
            variable: [...used].sort().map(variable),
        },
        environment: {
            id: ENVIRONMENT_ID,
            name: `${document.info?.title ?? "API"} (local)`,
            values: ENVIRONMENT_VARIABLES.map(item => ({
                key: item.key, value: item.key === "host" ? host : "", type: item.secret ? "secret" : "default", enabled: true,
            })),
            _postman_variable_scope: "environment",
        },
    };
}
