/*
    The words of the Model Context Protocol (MCP) that Tenshi speaks as a server (tenshi/mcp/server) and
    as a client (tenshi/mcp/client): JSON-RPC 2.0 messages over the Streamable HTTP transport
    (https://modelcontextprotocol.io, revision 2025-06-18; the revisions 2025-03-26 and 2024-11-05 are
    accepted too). Only what Tenshi uses is here: initialize, ping, tools and prompts. No package is
    needed for it (see the decisions of the).

    A request has an id and expects an answer; a notification ("notifications/initialized") has no id
    and gets none. An answer has a result, or an error with a code:

        { "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "ai_chat", "arguments": { "message": "Hi" } } }
        { "jsonrpc": "2.0", "id": 1, "result": { "content": [{ "type": "text", "text": "..." }] } }
        { "jsonrpc": "2.0", "id": 1, "error": { "code": -32602, "message": "Unknown tool: x" } }
*/

/** The revisions of the protocol Tenshi speaks, the newest first. */
export const MCP_PROTOCOL_VERSIONS: ReadonlyArray<string> = Object.freeze(["2025-06-18", "2025-03-26", "2024-11-05"]);
export const LATEST_MCP_PROTOCOL_VERSION = MCP_PROTOCOL_VERSIONS[0];

/** The header with the revision a client speaks after the initialization (Streamable HTTP). */
export const MCP_PROTOCOL_HEADER = "mcp-protocol-version";
/** The header with the session a server may give at the initialization. */
export const MCP_SESSION_HEADER = "mcp-session-id";

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
    jsonrpc: "2.0";
    /** Missing for a notification */
    id?: JsonRpcId;
    method: string;
    params?: Record<string, any>;
}

export interface JsonRpcError {
    code: number;
    message: string;
    data?: unknown;
}

export interface JsonRpcResponse {
    jsonrpc: "2.0";
    id: JsonRpcId;
    result?: any;
    error?: JsonRpcError;
}

/** The error codes: the ones of JSON-RPC, and two of the server range (-32000 to -32099). */
export const JSON_RPC_ERRORS = Object.freeze({
    PARSE_ERROR: -32700,
    INVALID_REQUEST: -32600,
    METHOD_NOT_FOUND: -32601,
    INVALID_PARAMS: -32602,
    INTERNAL_ERROR: -32603,
    /** No valid MCP token */
    UNAUTHORIZED: -32001,
    /** The token or the user may not use this tool or prompt */
    FORBIDDEN: -32003,
});

/** One piece of the content of a tool result or of a prompt message. */
export interface McpContent {
    type: string;
    text?: string;
    [key: string]: unknown;
}

/** The result of tools/call. */
export interface McpToolResult {
    content: McpContent[];
    /** true: the tool ran and failed (the model can read why and try something else) */
    isError?: boolean;
}

/** A tool as tools/list describes it. */
export interface McpToolDescriptor {
    name: string;
    description: string;
    inputSchema: Record<string, any>;
    annotations?: Record<string, unknown>;
}

/** Whether [value] is a JSON-RPC 2.0 request or notification (a method name and, maybe, an id). */
export function isJsonRpcRequest(value: unknown): value is JsonRpcRequest {
    const message = value as JsonRpcRequest;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
    if (message.jsonrpc !== "2.0" || typeof message.method !== "string" || message.method === "") return false;
    if (message.id !== undefined && message.id !== null && typeof message.id !== "string" && typeof message.id !== "number") return false;
    return message.params === undefined || (message.params !== null && typeof message.params === "object" && !Array.isArray(message.params));
}

/** Whether [message] is a notification (it gets no answer). */
export function isNotification(message: JsonRpcRequest): boolean {
    return message.id === undefined;
}

/** The revision both sides speak: the one the client asked for when Tenshi knows it, else the newest. */
export function negotiateProtocolVersion(requested: unknown): string {
    return typeof requested === "string" && MCP_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_MCP_PROTOCOL_VERSION;
}

export function rpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
    return { jsonrpc: "2.0", id, result };
}

export function rpcError(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
    return { jsonrpc: "2.0", id, error: data === undefined ? { code, message } : { code, message, data } };
}

/** A tool result with one text. */
export function textResult(text: string, isError: boolean = false): McpToolResult {
    return isError ? { content: [{ type: "text", text }], isError: true } : { content: [{ type: "text", text }] };
}

/** [text] cut to [maxChars] characters, saying it was cut. */
export function cutText(text: string, maxChars: number): string {
    return text.length > maxChars ? `${text.slice(0, maxChars)}…(truncated)` : text;
}
