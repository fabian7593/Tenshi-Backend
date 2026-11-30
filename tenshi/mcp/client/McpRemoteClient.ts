import net from "net";
import { McpError } from "tenshi/mcp/McpErrors";
import {
    isJsonRpcRequest, JsonRpcResponse, LATEST_MCP_PROTOCOL_VERSION, MCP_PROTOCOL_HEADER, MCP_PROTOCOL_VERSIONS, MCP_SESSION_HEADER,
} from "tenshi/mcp/McpProtocol";
import { McpHttpAnswer, McpHttpRequest, McpTransportError, postMcp } from "tenshi/mcp/client/McpHttpTransport";

/*
    The MCP client of Tenshi talking to ONE external server over Streamable HTTP. It is only
    built by McpServerDirectory.ts for a server of the allowlist: nothing else in Tenshi gives it a URL.

    Every operation opens its own short session: initialize, notifications/initialized, then the request
    (tools/list or tools/call). An answer may come as JSON or as a stream of Server-Sent Events whose
    data is the JSON-RPC answer. A session id the server gives (Mcp-Session-Id) is sent back.
*/

/** How to reach the server: its URL, its headers (the credentials) and its limits. */
export interface McpRemoteServer {
    url: string;
    headers: Record<string, string>;
    timeoutMs: number;
    maxResponseBytes: number;
    lookup?: net.LookupFunction;
}

/** A tool as the server describes it in tools/list. */
export interface RemoteTool {
    name: string;
    description: string;
    inputSchema: Record<string, any>;
    annotations?: Record<string, unknown>;
}

/** What tools/call answered. */
export interface RemoteToolResult {
    content: Array<Record<string, any>>;
    isError: boolean;
    structuredContent?: unknown;
}

export type McpSend = (request: McpHttpRequest) => Promise<McpHttpAnswer>;

interface Session {
    sessionId: string | null;
    protocolVersion: string;
}

/** The most pages of tools/list read (a server with more tools is cut there). */
const MAX_LIST_PAGES = 10;

/** The JSON-RPC answers inside a stream of Server-Sent Events (the "data:" lines of each event). */
export function messagesOfEventStream(text: string): unknown[] {
    const messages: unknown[] = [];
    for (const event of text.replace(/\r\n?/g, "\n").split(/\n\n+/)) {
        const data = event.split("\n").filter(line => line.startsWith("data:")).map(line => line.slice(5).replace(/^ /, "")).join("\n");
        if (data.trim() === "") continue;
        try {
            messages.push(JSON.parse(data));
        } catch {
            // An event that is not JSON is not an answer
        }
    }
    return messages;
}

/** The JSON-RPC answer with [id] in an HTTP answer of the server (JSON or Server-Sent Events). */
export function responseOf(answer: McpHttpAnswer, id: number): JsonRpcResponse {
    if (answer.status < 200 || answer.status >= 300) {
        throw new McpError("remote_error", `The MCP server answered ${answer.status}`);
    }
    let messages: unknown[];
    if (/text\/event-stream/i.test(answer.headers["content-type"] ?? "")) {
        messages = messagesOfEventStream(answer.body);
    } else {
        try {
            const parsed = JSON.parse(answer.body);
            messages = Array.isArray(parsed) ? parsed : [parsed];
        } catch {
            throw new McpError("remote_error", "The MCP server did not answer JSON");
        }
    }
    const response = messages.find((message: any) => message && typeof message === "object" && message.id === id && !isJsonRpcRequest(message)) as JsonRpcResponse | undefined;
    if (!response) throw new McpError("remote_error", "The MCP server did not answer the request");
    if (response.error) {
        throw new McpError("remote_error", `The MCP server refused it: ${String(response.error.message ?? "error").slice(0, 300)}`);
    }
    return response;
}

export class McpRemoteClient {
    private nextId = 1;

    constructor(private readonly server: McpRemoteServer, private readonly send: McpSend = postMcp) {}

    /** The tools of the server (tools/list, every page). */
    async listTools(): Promise<RemoteTool[]> {
        const session = await this.open();
        const tools: RemoteTool[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < MAX_LIST_PAGES; page++) {
            const result = await this.request(session, "tools/list", cursor ? { cursor } : {});
            tools.push(...(Array.isArray(result?.tools) ? result.tools : []));
            cursor = typeof result?.nextCursor === "string" && result.nextCursor !== "" ? result.nextCursor : undefined;
            if (!cursor) break;
        }
        return tools;
    }

    /** Calls the tool [name] (tools/call). [idempotencyKey] (the same every time this call runs) goes in _meta and as a header. */
    async callTool(name: string, args: Record<string, unknown>, idempotencyKey: string | null = null): Promise<RemoteToolResult> {
        const session = await this.open();
        const params: Record<string, unknown> = { name, arguments: args };
        if (idempotencyKey) params._meta = { idempotencyKey };
        const result = await this.request(session, "tools/call", params, idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {});
        return {
            content: Array.isArray(result?.content) ? result.content : [],
            isError: result?.isError === true,
            ...(result?.structuredContent !== undefined ? { structuredContent: result.structuredContent } : {}),
        };
    }

    /** initialize + notifications/initialized: the session of one operation. */
    private async open(): Promise<Session> {
        const id = this.nextId++;
        const answer = await this.post({ jsonrpc: "2.0", id, method: "initialize", params: {
            protocolVersion: LATEST_MCP_PROTOCOL_VERSION,
            capabilities: {},
            clientInfo: { name: "tenshi", version: "2.0.0" },
        } }, { sessionId: null, protocolVersion: LATEST_MCP_PROTOCOL_VERSION });
        const result = responseOf(answer, id).result ?? {};
        const protocolVersion = MCP_PROTOCOL_VERSIONS.includes(result.protocolVersion) ? result.protocolVersion : null;
        if (protocolVersion === null) {
            throw new McpError("remote_error", `The MCP server speaks a revision Tenshi does not (${String(result.protocolVersion ?? "none").slice(0, 30)})`);
        }
        const session: Session = { sessionId: answer.headers[MCP_SESSION_HEADER] || null, protocolVersion };
        await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
        return session;
    }

    private async request(session: Session, method: string, params: Record<string, unknown>, extraHeaders: Record<string, string> = {}): Promise<any> {
        const id = this.nextId++;
        return responseOf(await this.post({ jsonrpc: "2.0", id, method, params }, session, extraHeaders), id).result;
    }

    private async post(message: Record<string, unknown>, session: Session, extraHeaders: Record<string, string> = {}): Promise<McpHttpAnswer> {
        const headers: Record<string, string> = {
            ...this.server.headers,
            ...extraHeaders,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
            [MCP_PROTOCOL_HEADER]: session.protocolVersion,
        };
        if (session.sessionId) headers[MCP_SESSION_HEADER] = session.sessionId;
        try {
            return await this.send({
                url: this.server.url, body: JSON.stringify(message), headers,
                timeoutMs: this.server.timeoutMs, maxResponseBytes: this.server.maxResponseBytes, lookup: this.server.lookup,
            });
        } catch (error) {
            if (error instanceof McpTransportError) throw new McpError("unreachable", error.message);
            throw error;
        }
    }
}
