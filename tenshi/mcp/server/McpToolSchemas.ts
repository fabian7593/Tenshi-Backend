import type { JsonSchema } from "tenshi/ai/json/JsonSchema";
import type { ModuleMcpTool } from "tenshi/modules/defineModule";

/*
    The input of an MCP tool of Tenshi, from the OpenAPI document of the application.

    A tool is a route ("POST /rag/search"). Its arguments are ONE object, built from what the route
    declares in openapi.json (that is: its DTO, its validations, its required fields and its describe()):

        the path parameters      required properties ("id" of /ai/conversations/{id})
        the query parameters     properties ("page", "size"...)
        the JSON body            its properties, at the same level (a body that is not an object, a
                                 list for example, is the property "body")

    A tool may say which optional arguments it offers, in its own words ("arguments"), and which keys of the
    answer a model reads ("fields"): a small model fills in every filter it sees, and identifiers and dates
    only cost tokens.

    A name that is both a parameter and a field of the body is the parameter. The values the tool
    always sends ("fixed") are not shown to the model. No other property is accepted.
*/

/** How the arguments of a tool become the request of its route. */
export interface ToolBinding {
    /** "post" */
    method: string;
    /** The path with its parameters as ":name" ("/ai/conversations/:id") */
    path: string;
    pathParams: string[];
    queryParams: string[];
    /** The route reads a JSON body */
    hasBody: boolean;
    /** The body is the argument "body" (it is not an object) */
    bodyAsArgument: boolean;
    inputSchema: JsonSchema;
}

/** The method and the path of an operation written "METHOD /path" (":id" or "{id}"). */
export function splitOperation(operation: string): { method: string; path: string } {
    const [method, path] = operation.trim().split(/\s+/, 2);
    return { method: method.toLowerCase(), path: path.replace(/\{([A-Za-z0-9_]+)\}/g, ":$1") };
}

/** The path as the OpenAPI document writes it ("/ai/conversations/{id}"). */
export function openApiPathOf(path: string): string {
    return path.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

const MAX_REF_DEPTH = 8;

/** [value] with every "#/components/..." $ref replaced by what it points to (a cycle stops at a depth: {}). */
export function resolveRefs(value: any, document: any, depth: number = 0): any {
    if (Array.isArray(value)) return value.map(item => resolveRefs(item, document, depth));
    if (value === null || typeof value !== "object") return value;
    if (typeof value.$ref === "string") {
        if (depth >= MAX_REF_DEPTH || !value.$ref.startsWith("#/")) return {};
        const target = value.$ref.slice(2).split("/").reduce((node: any, key: string) => (node == null ? undefined : node[key]), document);
        return target === undefined ? {} : resolveRefs(target, document, depth + 1);
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveRefs(item, document, depth)]));
}

/** The properties and the required names of an object schema, with its allOf parts merged. */
function objectParts(schema: any): { properties: Record<string, JsonSchema>; required: string[] } | null {
    if (!schema || typeof schema !== "object") return null;
    const parts = [schema, ...(Array.isArray(schema.allOf) ? schema.allOf : [])];
    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    let isObject = schema.type === "object";
    for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "object" || part.properties) isObject = true;
        Object.assign(properties, part.properties ?? {});
        required.push(...(Array.isArray(part.required) ? part.required : []));
    }
    return isObject ? { properties, required: [...new Set(required)] } : null;
}

/** A schema with a description added when it has none. */
function described(schema: unknown, description: unknown): JsonSchema {
    const base = schema && typeof schema === "object" ? { ...(schema as JsonSchema) } : {};
    if (typeof description === "string" && description !== "" && base.description === undefined) base.description = description;
    return base;
}

/**
 * The binding of [tool] to its operation in [document] (the parsed openapi.json), or null when the
 * document does not have that operation (the tool is then not offered: run npm run contract).
 */
export function bindTool(document: any, tool: Pick<ModuleMcpTool, "operation" | "fixed" | "arguments">): ToolBinding | null {
    const { method, path } = splitOperation(tool.operation);
    const operation = document?.paths?.[openApiPathOf(path)]?.[method];
    if (!operation || typeof operation !== "object") return null;
    const resolved = resolveRefs(operation, document);
    const fixed = Object.keys(tool.fixed ?? {});

    const properties: Record<string, JsonSchema> = {};
    const required: string[] = [];
    const pathParams: string[] = [];
    const queryParams: string[] = [];
    for (const parameter of Array.isArray(resolved.parameters) ? resolved.parameters : []) {
        const name = String(parameter?.name ?? "");
        if (name === "" || fixed.includes(name) || (parameter.in !== "path" && parameter.in !== "query")) continue;
        properties[name] = described(parameter.schema, parameter.description);
        if (parameter.in === "path") {
            pathParams.push(name);
            required.push(name);
        } else {
            queryParams.push(name);
            if (parameter.required === true) required.push(name);
        }
    }

    const bodySchema = resolved.requestBody?.content?.["application/json"]?.schema;
    const hasBody = bodySchema !== undefined && ["post", "put", "patch", "delete"].includes(method);
    const body = hasBody ? objectParts(bodySchema) : null;
    const bodyAsArgument = hasBody && body === null;
    if (body !== null) {
        for (const [name, schema] of Object.entries(body.properties)) {
            if (fixed.includes(name) || pathParams.includes(name)) continue;
            // 3.1.22: a field of the body that is also a filter of the query goes in the body (role_code of an invitation)
            const inQuery = queryParams.indexOf(name);
            if (inQuery >= 0) {
                queryParams.splice(inQuery, 1);
                const at = required.indexOf(name);
                if (at >= 0) required.splice(at, 1);
            }
            properties[name] = described(schema, undefined);
            if (body.required.includes(name)) required.push(name);
        }
    } else if (bodyAsArgument) {
        properties.body = described(bodySchema, "The body of the request");
        if (resolved.requestBody?.required === true) required.push("body");
    }

    // 3.1.23: only the optional arguments the tool offers, each one with its own words
    if (tool.arguments !== undefined) {
        for (const name of Object.keys(properties)) {
            const words = tool.arguments[name];
            if (words !== undefined) properties[name] = { ...properties[name], description: words };
            else if (!required.includes(name)) delete properties[name];
        }
    }
    const inputSchema: JsonSchema = { type: "object", properties, additionalProperties: false };
    if (required.length > 0) inputSchema.required = [...new Set(required)];
    return { method, path, pathParams, queryParams, hasBody, bodyAsArgument, inputSchema };
}

/**
 * [value] without the keys [hidden] at any depth (3.1.22): the secrets a route answers only for a person (the token of an
 * invitation) never reach a model nor the steps of a run. A copy: [value] is not changed.
 */
export function withoutHidden(value: unknown, hidden: readonly string[]): unknown {
    if (hidden.length === 0 || value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(item => withoutHidden(item, hidden));
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !hidden.includes(key))
        .map(([key, item]) => [key, withoutHidden(item, hidden)]));
}

/** [value] with only the keys [fields] (each row of a list, or the object): what a model reads (3.1.23). A copy. */
export function withOnlyFields(value: unknown, fields: readonly string[] | undefined): unknown {
    if (fields === undefined || value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(item => withOnlyFields(item, fields));
    const row = value as Record<string, unknown>;
    return Object.fromEntries(fields.filter(key => key in row).map(key => [key, row[key]]));
}

/**
 * 3.1.23: the answer [body] of a route as an agent reads it: the data, without what is hidden and with only the fields of
 * the tool. A list says what its rows alone do not: a page of a longer list says how many there are (a model would count
 * the rows it got), and an empty one with filters says so (a model takes it for "there is nothing").
 */
export function answerForAgent(body: unknown, tool: Pick<ModuleMcpTool, "hidden" | "fields">, sent: Record<string, unknown>): unknown {
    const whole = body !== null && typeof body === "object" && !Array.isArray(body) ? body as Record<string, any> : null;
    const data = withOnlyFields(withoutHidden(whole !== null && "data" in whole ? whole.data : body, tool.hidden ?? []), tool.fields);
    if (!Array.isArray(data)) return data;
    const filters = Object.keys(sent).filter(name => sent[name] !== undefined && sent[name] !== null && sent[name] !== "");
    if (data.length === 0 && filters.length > 0) {
        return { rows: [], note: `Nothing matches ${filters.map(name => `${name}=${String(sent[name]).slice(0, 60)}`).join(", ")}. `
            + "Call it again without these arguments to see everything." };
    }
    const total = Number(whole?.pagination?.total ?? data.length);
    return total > data.length ? { rows: data, total, note: `These are ${data.length} of ${total}.` } : data;
}

/** The request of the route of [binding] for these arguments (and the fixed values of the tool). */
export function routeCallOf(binding: ToolBinding, args: Record<string, unknown>, fixed: Record<string, unknown> = {}): {
    method: string; path: string; query: Record<string, string>; body: unknown;
} {
    const values: Record<string, unknown> = { ...args, ...fixed };
    const textOf = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
    const path = binding.path.replace(/:([A-Za-z0-9_]+)/g, (_whole, name: string) => encodeURIComponent(textOf(values[name] ?? "")));
    const query: Record<string, string> = {};
    for (const name of binding.queryParams) {
        if (values[name] !== undefined && values[name] !== null) query[name] = textOf(values[name]);
    }
    let body: unknown = undefined;
    if (binding.bodyAsArgument) {
        body = values.body;
    } else if (binding.hasBody) {
        body = Object.fromEntries(Object.entries(values)
            .filter(([name]) => !binding.pathParams.includes(name) && !binding.queryParams.includes(name)));
    }
    return { method: binding.method, path, query, body };
}
