/*
    The typed TypeScript client for a front end (Tenshi Web), generated from the OpenAPI document
    (npm run client). One file with no dependencies: the types of the bodies and the answers, and a
    method per operation named like its operationId. It uses fetch, so it works in a browser and in Node 18+.
*/

type Json = Record<string, any>;

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

function resolve(document: Json, schema: Json | undefined): Json {
    if (schema && typeof schema.$ref === "string") {
        return document.components?.schemas?.[schema.$ref.split("/").pop() as string] ?? {};
    }
    return schema ?? {};
}

/** Merges allOf into one object schema (properties and required fields). */
function flatten(document: Json, schema: Json | undefined): Json {
    const base = resolve(document, schema);
    if (!Array.isArray(base.allOf)) return base;
    const merged: Json = { type: "object", properties: {}, required: [] };
    for (const part of base.allOf) {
        const flat = flatten(document, part);
        Object.assign(merged.properties, flat.properties ?? {});
        merged.required.push(...(flat.required ?? []));
    }
    return merged;
}

/** A property name as it must be written in a type ("Idempotency-Key" needs quotes). */
function key(name: string): string {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

/** The TypeScript type of a JSON Schema. */
export function tsType(document: Json, schema: Json | undefined): string {
    if (!schema || Object.keys(schema).length === 0) return "unknown";
    if (typeof schema.$ref === "string") return schema.$ref.split("/").pop() as string;
    if (Array.isArray(schema.allOf)) return objectType(document, flatten(document, schema), true);
    const types: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
    if (types.length === 0) return Array.isArray(schema.anyOf) ? schema.anyOf.map((item: Json) => tsType(document, item)).join(" | ") : "unknown";
    return types.map(type => {
        switch (type) {
            case "string": return "string";
            case "integer":
            case "number": return "number";
            case "boolean": return "boolean";
            case "null": return "null";
            case "array": return `Array<${tsType(document, schema.items)}>`;
            default: return objectType(document, schema, false);
        }
    }).join(" | ");
}

/** An object type; [optional] true = every property is optional (the body of a request). */
function objectType(document: Json, schema: Json, optional: boolean): string {
    const properties = Object.entries<Json>(schema.properties ?? {});
    if (properties.length === 0) return "Record<string, unknown>";
    const required: string[] = schema.required ?? [];
    const lines = properties.map(([name, value]) => `${key(name)}${optional && !required.includes(name) ? "?" : ""}: ${tsType(document, value)}`);
    return `{ ${lines.join("; ")} }`;
}

/** The interface of a named schema. The "...Input" schemas (what a route reads) have optional fields. */
function interfaceOf(document: Json, name: string, schema: Json): string {
    const optional = name.endsWith("Input");
    const required: string[] = schema.required ?? [];
    const lines = Object.entries<Json>(schema.properties ?? {}).map(([property, value]) =>
        `    ${key(property)}${optional && !required.includes(property) ? "?" : ""}: ${tsType(document, value)};`);
    return `export interface ${name} {\n${lines.join("\n")}\n}\n`;
}

/** The members of the options of one operation. */
function optionsOf(document: Json, operation: Json): { members: string[]; required: boolean } {
    const members: string[] = [];
    let required = false;
    const parameters: Json[] = operation.parameters ?? [];
    const group = (location: string, member: string) => {
        const list = parameters.filter(parameter => parameter.in === location);
        if (list.length === 0) return;
        const mandatory = list.some(parameter => parameter.required);
        required = required || mandatory;
        members.push(`${member}${mandatory ? "" : "?"}: { ${list.map(parameter =>
            `${key(parameter.name)}${parameter.required ? "" : "?"}: ${tsType(document, parameter.schema)}`).join("; ")} }`);
    };
    group("path", "params");
    group("query", "query");
    group("header", "headers");
    const content = operation.requestBody?.content ?? {};
    const other = Object.keys(content).find(name => name !== "application/json" && name !== "multipart/form-data");
    const media = content["application/json"] ?? content["multipart/form-data"] ?? (other ? content[other] : undefined);
    if (media) {
        const type = media === content["multipart/form-data"] ? "FormData" : media === content[other ?? ""] && !content["application/json"]
            ? "Blob | ArrayBuffer | Uint8Array | string" : tsType(document, media.schema);
        const mandatory = operation.requestBody.required === true;
        required = required || mandatory;
        members.push(`body${mandatory ? "" : "?"}: ${type}`);
    }
    return { members, required };
}

const RUNTIME = `/** The body of every answer of Tenshi: { status, data, info, pagination? }. */
export interface ApiEnvelope<T> {
    status: ApiStatus;
    data: T;
    info: string | null;
    pagination?: Pagination;
}

/** What the server answered when the status is not 2xx. */
export class TenshiApiError extends Error {
    constructor(public readonly httpStatus: number, public readonly body: unknown) {
        super(\`The API answered \${httpStatus}\`);
        this.name = "TenshiApiError";
    }
}

export interface TenshiClientOptions {
    /** The address of the API ("https://api.example.com"), without a trailing slash */
    baseUrl: string;
    /** The key of SERVER.SECRET_API_KEY (sent as x-api-key) */
    apiKey?: string;
    /** The access token of the user, read on every request */
    getToken?: () => string | null | undefined | Promise<string | null | undefined>;
    /** A fetch to use instead of the global one (tests, Node) */
    fetch?: typeof fetch;
}

interface RequestOptions {
    params?: Record<string, string | number>;
    query?: Record<string, unknown>;
    headers?: Record<string, string | number>;
    body?: unknown;
}

export class TenshiClient {
    constructor(private readonly options: TenshiClientOptions) {}

    private async request<T>(method: string, path: string, options: RequestOptions = {}, contentType = "application/json"): Promise<T> {
        let url = this.options.baseUrl.replace(/\\/+$/, "") + path.replace(/\\{(\\w+)\\}/g, (_match, name: string) => encodeURIComponent(String(options.params?.[name])));
        const query = new URLSearchParams();
        for (const [name, value] of Object.entries(options.query ?? {})) {
            if (value !== undefined && value !== null) query.append(name, String(value));
        }
        if (query.toString() !== "") url += \`?\${query.toString()}\`;

        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(options.headers ?? {})) headers[name] = String(value);
        if (this.options.apiKey) headers["x-api-key"] = this.options.apiKey;
        const token = this.options.getToken ? await this.options.getToken() : null;
        if (token) headers.Authorization = \`Bearer \${token}\`;
        const body = options.body;
        const isForm = typeof FormData !== "undefined" && body instanceof FormData;
        // A form, text or bytes go as they are; anything else is JSON
        const isRaw = isForm || typeof body === "string" || body instanceof ArrayBuffer || ArrayBuffer.isView(body) || (typeof Blob !== "undefined" && body instanceof Blob);
        if (body !== undefined && !isForm) headers["Content-Type"] = contentType;

        const send = this.options.fetch ?? fetch;
        const response = await send(url, {
            method,
            headers,
            body: body === undefined ? undefined : isRaw ? (body as NonNullable<Parameters<typeof fetch>[1]>["body"]) : JSON.stringify(body),
        });
        const text = await response.text();
        let parsed: unknown = text;
        try {
            parsed = text === "" ? null : JSON.parse(text);
        } catch {
            // not JSON (a file, a page): the text is returned as it is
        }
        if (!response.ok) throw new TenshiApiError(response.status, parsed);
        return parsed as T;
    }
`;

/** The source of the TypeScript client of [document]. */
export function clientFromOpenApi(document: Json): string {
    const interfaces = Object.entries<Json>(document.components?.schemas ?? {})
        .map(([name, schema]) => interfaceOf(document, name, schema));

    const methods: string[] = [];
    for (const [path, operations] of Object.entries<Json>(document.paths ?? {})) {
        for (const method of METHODS.filter(name => operations[name])) {
            const operation = operations[method];
            const options = optionsOf(document, operation);
            const success = operation.responses?.["200"]?.content?.["application/json"]?.schema;
            const data = success?.properties?.data;
            const result = data === undefined ? "unknown" : `ApiEnvelope<${tsType(document, data)}>`;
            const argument = options.members.length === 0 ? "" : `options${options.required ? "" : "?"}: { ${options.members.join("; ")} }`;
            const other = Object.keys(operation.requestBody?.content ?? {}).find(name => name !== "application/json" && name !== "multipart/form-data");
            const contentType = other && !operation.requestBody.content["application/json"] ? `, ${JSON.stringify(other)}` : "";
            const call = options.members.length === 0 ? "" : `, options${contentType}`;
            methods.push(
                `    /** ${String(operation.summary ?? `${method.toUpperCase()} ${path}`).replace(/\*\//g, "* /")} */\n` +
                `    ${operation.operationId}(${argument}): Promise<${result}> {\n` +
                `        return this.request<${result}>("${method.toUpperCase()}", ${JSON.stringify(path)}${call});\n` +
                `    }\n`);
        }
    }

    return `// Generated by npm run client from openapi.json (do not edit it by hand).
/* eslint-disable */

${interfaces.join("\n")}
${RUNTIME}
${methods.join("\n")}}
`;
}
