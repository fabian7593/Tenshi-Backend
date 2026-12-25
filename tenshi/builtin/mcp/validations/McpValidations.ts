import { Request } from "@TenshiJS/modules/index";
import { config } from "@TenshiJS/index";
import { McpError } from "@TenshiJS/mcp/McpErrors";
import { FieldErrorCode, FieldErrorParams, invalidFactory } from "@TenshiJS/errors/FieldErrors";
import { MCP_AUTH_TYPES, MCP_SERVER_NAME } from "@TenshiJS/mcp/client/McpServerDirectory";
import { REMOTE_TOOL_NAME } from "@TenshiJS/mcp/client/McpRemoteTools";

/*
    The readers of the bodies of the routes of the module mcp. Each one gives typed values
    or throws McpError "invalid" with what is wrong (the routes answer 400). The URL of a server is
    checked by the admin service (it resolves the host: the SSRF checks).
*/

/** What POST /mcp/tokens may bring. */
export interface TokenInput {
    name: string;
    /** The tools of the token (null: every tool the user may use) */
    tools: string[] | null;
    expiresInDays: number;
    /** Phase 4: the end date the person chose (expires_at), instead of a number of days */
    expiresAt?: Date;
}

/** What POST and PUT /mcp/servers may bring (only the fields of the body: an edit brings some). */
export interface ServerInput {
    name?: string;
    url?: string;
    description?: string | null;
    authType?: string;
    authHeader?: string | null;
    /** The secret of the authentication (null: remove it) */
    credentials?: string | null;
    tools?: Array<{ name: string; approval: boolean }>;
    timeoutMs?: number;
    isActive?: boolean;
}

/** Headers an MCP server credential cannot use (the protocol and the transport need them). */
const RESERVED_HEADERS = ["content-type", "accept", "content-length", "host", "mcp-protocol-version", "mcp-session-id", "idempotency-key"];
const HEADER_NAME = /^[A-Za-z0-9-]{1,100}$/;

function body(req: Request): Record<string, any> {
    return req.body !== null && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
}

const makeInvalid = invalidFactory(message => new McpError("invalid", message));
function invalid(field: string, code: FieldErrorCode, message: string, params?: FieldErrorParams): never {
    throw makeInvalid(field, code, message, params);
}

function optionalText(value: unknown, name: string, max: number): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") invalid(name, "invalid", `${name} must be a text`);
    return value.trim() === "" ? null : value.trim().slice(0, max);
}

/** A whole number from [min] to [max]. */
function wholeNumber(value: unknown, name: string, min: number, max: number): number {
    const number = Number(value);
    if (typeof value === "boolean" || !Number.isInteger(number) || number < min || number > max) invalid(name, "out_of_range", `${name} must be a whole number from ${min} to ${max}`, { min, max });
    return number;
}

/** Phase 4: expires_at, a moment from now to MCP.SERVER.TOKEN_DAYS days ahead. */
function endDate(value: unknown, maxDays: number, now: Date): Date {
    const date = typeof value === "string" && value.trim() !== "" ? new Date(value.trim()) : null;
    if (date === null || Number.isNaN(date.getTime())) invalid("expires_at", "invalid", "expires_at must be a date and time (2027-01-31T23:59:59Z)");
    const latest = now.getTime() + maxDays * 86_400_000;
    if (date.getTime() <= now.getTime() || date.getTime() > latest) {
        invalid("expires_at", "out_of_range", `expires_at must be after now and at most ${maxDays} days ahead (MCP.SERVER.TOKEN_DAYS)`, { max: maxDays });
    }
    return date;
}

/** POST /mcp/tokens { name, tools?, expires_in_days? | expires_at? } */
export function readTokenBody(req: Request, now: Date = new Date()): TokenInput {
    const values = body(req);
    const name = optionalText(values.name, "name", 100);
    if (name === null) invalid("name", "required", "name is required (a name for the MCP client, e.g. \"My assistant\")");
    let tools: string[] | null = null;
    if (values.tools !== undefined && values.tools !== null) {
        if (!Array.isArray(values.tools) || values.tools.length === 0 || values.tools.some((tool: unknown) => typeof tool !== "string")) {
            invalid("tools", "invalid", "tools must be a list of tool names (GET /mcp/tools), or be left out for every tool you may use");
        }
        tools = [...new Set(values.tools as string[])];
    }
    const maxDays = config.MCP.SERVER.TOKEN_DAYS;
    const hasDays = values.expires_in_days !== undefined && values.expires_in_days !== null;
    if (values.expires_at !== undefined && values.expires_at !== null) {
        if (hasDays) invalid("expires_at", "invalid", "Send expires_at or expires_in_days, not both");
        const expiresAt = endDate(values.expires_at, maxDays, now);
        return { name, tools, expiresInDays: Math.max(1, Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000)), expiresAt };
    }
    const expiresInDays = hasDays ? wholeNumber(values.expires_in_days, "expires_in_days", 1, maxDays) : maxDays;
    return { name, tools, expiresInDays };
}

/** Phase 4, PUT /mcp/organization { tokens_allowed }: whether the people of the company may connect their own AI. */
export function readOrganizationBody(req: Request): { tokensAllowed: boolean } {
    const value = body(req).tokens_allowed;
    if (typeof value !== "boolean") invalid("tokens_allowed", value === undefined || value === null ? "required" : "invalid", "tokens_allowed must be true or false");
    return { tokensAllowed: value };
}

/**
 * The allowed tools of a server: [{ name, approval? }], up to 100 of them, without repeats. Phase 4: the list may be
 * empty (a server is added first, synced, and then its tools are chosen among the ones it offers). 3.2.6: a tool that does not say
 * its approval asks a person first; only an explicit false lets it run alone.
 */
function readTools(value: unknown): Array<{ name: string; approval: boolean }> {
    if (!Array.isArray(value) || value.length > 100) {
        invalid("tools", value === undefined || value === null ? "required" : "invalid", "tools must be a list of at most 100 allowed tools: [{ \"name\": \"search\", \"approval\": false }]");
    }
    const seen = new Set<string>();
    return value.map((item: any) => {
        const name = typeof item === "string" ? item : item?.name;
        if (typeof name !== "string" || !REMOTE_TOOL_NAME.test(name)) invalid("tools", "format", "every tool needs a name of letters, digits, _ or - (at most 40)");
        if (seen.has(name)) invalid("tools", "duplicate", `the tool "${name}" is repeated`);
        seen.add(name);
        const approval = typeof item === "object" ? item.approval : undefined;
        if (approval !== undefined && typeof approval !== "boolean") invalid("tools", "invalid", `approval of the tool "${name}" must be true or false`);
        return { name, approval: approval !== false };
    });
}

/**
 * POST /mcp/servers { name, url, description?, auth_type?, auth_header?, credentials?, tools?, timeout_ms?, is_active? }
 * and PUT /mcp/servers/:id (the same without name: it never changes). [partial] (an edit): only the fields the body has.
 */
export function readServerBody(req: Request, partial: boolean): ServerInput {
    const values = body(req);
    const input: ServerInput = {};
    if (!partial) {
        if (typeof values.name !== "string" || values.name === "") invalid("name", "required", "name is required: lowercase letters, digits and _, starting with a letter (at most 20), e.g. \"github\"");
        if (!MCP_SERVER_NAME.test(values.name)) {
            invalid("name", "format", "name is required: lowercase letters, digits and _, starting with a letter (at most 20), e.g. \"github\"");
        }
        input.name = values.name;
        if (typeof values.url !== "string" || values.url.trim() === "") invalid("url", "required", "url is required (the Streamable HTTP endpoint of the server)");
    } else if (values.name !== undefined) {
        invalid("name", "invalid", "name never changes (the names of its tools start with it): remove the server and add another one");
    }
    if (values.url !== undefined) {
        if (typeof values.url !== "string" || values.url.trim() === "") invalid("url", "required", "url must be the Streamable HTTP endpoint of the server");
        input.url = values.url.trim();
    }
    if (values.description !== undefined) input.description = optionalText(values.description, "description", 2000);
    if (values.auth_type !== undefined) {
        if (!MCP_AUTH_TYPES.includes(values.auth_type)) invalid("auth_type", "invalid", `auth_type must be one of ${MCP_AUTH_TYPES.join(", ")}`);
        input.authType = values.auth_type;
    }
    if (values.auth_header !== undefined) {
        const header = optionalText(values.auth_header, "auth_header", 100);
        if (header !== null && (!HEADER_NAME.test(header) || RESERVED_HEADERS.includes(header.toLowerCase()))) {
            invalid("auth_header", "format", "auth_header must be the name of a header (letters, digits and -) that the protocol does not use");
        }
        input.authHeader = header;
    }
    if (values.credentials !== undefined) {
        if (values.credentials !== null && (typeof values.credentials !== "string" || values.credentials === "" || values.credentials.length > 4000)) {
            invalid("credentials", values.credentials === "" ? "required" : typeof values.credentials === "string" ? "too_long" : "invalid", "credentials must be the secret of the server (a text of at most 4000 characters), or null to remove it", typeof values.credentials === "string" && values.credentials !== "" ? { max: 4000 } : undefined);
        }
        input.credentials = values.credentials;
    }
    if (values.tools !== undefined) input.tools = readTools(values.tools);
    if (values.timeout_ms !== undefined) input.timeoutMs = wholeNumber(values.timeout_ms, "timeout_ms", 100, config.MCP.CLIENT.TIMEOUT_MS);
    if (values.is_active !== undefined) {
        if (typeof values.is_active !== "boolean") invalid("is_active", "invalid", "is_active must be true or false");
        input.isActive = values.is_active;
    }
    if (partial && Object.keys(input).length === 0) {
        invalid("body", "required", "Send at least one of url, description, auth_type, auth_header, credentials, tools, timeout_ms or is_active");
    }
    return input;
}
