import net from "net";
import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { McpServer } from "tenshi/entity/McpServer";
import { SecretBox } from "tenshi/security/SecretBox";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { currentOrganizationId } from "tenshi/tenancy/TenantContext";
import type { AITool, AIToolContext } from "tenshi/ai/tools/ToolLoop";
import { cutText } from "tenshi/mcp/McpProtocol";
import { McpError } from "tenshi/mcp/McpErrors";
import { guardedLookup, isRefusedLiteral, refusedAddresses, SsrfSettings } from "tenshi/webhooks/SsrfGuard";
import { McpRemoteClient, McpSend, RemoteToolResult } from "tenshi/mcp/client/McpRemoteClient";
import { checkRemoteTool, remoteResultText, ToolDefinition } from "tenshi/mcp/client/McpRemoteTools";

/*
    Tenshi as an MCP client: the external servers of the allowlist (table mcp_servers) and
    their tools for the tool loop and the agents of the.

        const tools = await externalMcpTools(["github"]);                 // AITool[]: "github__search_issues"...
        const agent = { name: "researcher", role: "...", tools };

    The rules, all of them checked HERE, the only place that builds an MCP client:
      - Tenshi NEVER connects to a server that is not in the table, active and not deleted: a name that is
        not there is refused before any connection (and audited, mcp.external_call_refused);
      - only the tools its row allows are offered and called; a tool of the list that was never synced
        (POST /mcp/servers/:id/sync) is not offered;
      - the model sees the definitions that the sync checked (McpRemoteTools.ts), never what the server
        says later;
      - a tool with approval waits for a person (AITool.sideEffects: the run of agents pauses, F1);
      - every tool needs the permission mcp.use_tools of the user of the call (the guardrail tool_policy);
      - the URL passes the SSRF checks of the webhooks before every call and at connect time, the
        credentials (encrypted with MCP.ENCRYPTION_KEY) go only to that URL, redirects are not followed,
        the call has a timeout and the answer a size limit;
      - what a tool answers goes to the model fenced as untrusted data (the tool loop, F2b);
      - every call is audited (mcp.external_tool_called), with its server, tool and result, never its data.
*/

/** The name of a server of the allowlist: it becomes the start of the names of its tools ("github__search"). */
export const MCP_SERVER_NAME = /^[a-z][a-z0-9_]{0,19}$/;
/** What joins the name of the server and the name of the tool for the model. */
export const MCP_TOOL_SEPARATOR = "__";
/** The permission the user of a call needs to use the tools of the external servers (guardrail tool_policy). */
export const MCP_TOOLS_PERMISSION = "mcp.use_tools";
/** The kinds of authentication of a server. */
export const MCP_AUTH_TYPES: ReadonlyArray<string> = Object.freeze(["none", "bearer", "header"]);

/** One allowed tool of a server. */
export interface AllowedTool {
    name: string;
    /** A person approves every call first (3.2.6: unless it says false) */
    approval: boolean;
}

function parseList<T>(text: string | null | undefined): T[] {
    if (!text) return [];
    try {
        const value = JSON.parse(text);
        return Array.isArray(value) ? value : [];
    } catch {
        return [];
    }
}

/** The allowed tools of a row. */
export function allowedToolsOf(server: Pick<McpServer, "tools">): AllowedTool[] {
    return parseList<any>(server.tools)
        .filter(item => item && typeof item.name === "string")
        .map(item => ({ name: item.name, approval: item.approval !== false }));
}

/** One tool a server offered at its last sync (phase 4): refused says why it cannot be allowed (null: it can). */
export interface OfferedTool {
    name: string;
    description: string;
    refused: string | null;
}

/** Every tool the last sync found on [server] (empty: never synced). */
export function offeredToolsOf(server: Pick<McpServer, "remote_tools">): OfferedTool[] {
    return parseList<any>(server.remote_tools)
        .filter(item => item && typeof item.name === "string")
        .map(item => ({
            name: item.name, description: typeof item.description === "string" ? item.description : "",
            refused: typeof item.refused === "string" ? item.refused : null,
        }));
}

/** The definitions the last sync kept (only of allowed tools). */
export function definitionsOf(server: Pick<McpServer, "tool_definitions">): ToolDefinition[] {
    return parseList<ToolDefinition>(server.tool_definitions).filter(item => item && typeof item.name === "string");
}

/** The SSRF settings of the external servers (MCP.CLIENT). */
export function mcpSsrfSettings(): SsrfSettings {
    const client = ConfigManager.getInstance().getConfig().MCP.CLIENT;
    return { BLOCK_PRIVATE_NETWORKS: client.BLOCK_PRIVATE_NETWORKS, ALLOWED_HOSTS: client.ALLOWED_HOSTS };
}

/** The context that binds the encrypted credentials to their server (a copy into another row does not decrypt). */
export function credentialContext(serverName: string): string {
    return `mcp_server:${serverName}`;
}

function secretBox(): SecretBox {
    const key = ConfigManager.getInstance().getConfig().MCP.ENCRYPTION_KEY;
    if (String(key ?? "").trim() === "") {
        throw new McpError("not_configured", "A server with credentials needs MCP.ENCRYPTION_KEY (TENSHI_MCP_ENCRYPTION_KEY) to keep them encrypted");
    }
    return new SecretBox(key);
}

/** [secret] encrypted for the server [serverName]. */
export function encryptCredentials(serverName: string, secret: string): string {
    return secretBox().encrypt(Buffer.from(secret, "utf8"), credentialContext(serverName));
}

/** The headers that authenticate Tenshi with [server] (its secret decrypted only here, only to call it). */
export function authHeadersOf(server: Pick<McpServer, "name" | "auth_type" | "auth_header" | "credentials_encrypted">): Record<string, string> {
    if (server.auth_type === "none" || !server.credentials_encrypted) return {};
    const secret = secretBox().decrypt(server.credentials_encrypted, credentialContext(server.name)).toString("utf8");
    return server.auth_type === "bearer" ? { Authorization: `Bearer ${secret}` } : { [String(server.auth_header)]: secret };
}

/**
 * Checks the URL of a server: http or https (https in production unless the host is in
 * MCP.CLIENT.ALLOWED_HOSTS), no user or password inside, and (MCP.CLIENT.BLOCK_PRIVATE_NETWORKS) a host
 * that resolves only to public addresses. Returns it normalized; throws McpError "invalid".
 */
export async function checkServerUrl(url: unknown, lookup?: (hostname: string, options: { all: true }) => Promise<Array<{ address: string; family: number }>>): Promise<string> {
    let parsed: URL;
    try {
        parsed = new URL(String(url ?? ""));
    } catch {
        throw new McpError("invalid", "url must be an absolute URL (https://example.com/mcp)");
    }
    const settings = mcpSsrfSettings();
    const allowedHost = settings.ALLOWED_HOSTS.includes(parsed.hostname.toLowerCase());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new McpError("invalid", "url must use http or https");
    if (process.env.NODE_ENV === "production" && parsed.protocol !== "https:" && !allowedHost) throw new McpError("invalid", "In production url must use https");
    if (parsed.username !== "" || parsed.password !== "") throw new McpError("invalid", "url must not carry a user or a password: use the credentials of the server");
    if (String(url).length > 2000) throw new McpError("invalid", "url is longer than 2000 characters");
    let refused: string[];
    try {
        refused = await refusedAddresses(parsed.hostname, settings, lookup);
    } catch {
        throw new McpError("invalid", `The host of the url (${parsed.hostname}) cannot be resolved`);
    }
    if (refused.length > 0) {
        throw new McpError("invalid", `The url points to a private or local address (${parsed.hostname}): use a public address, ` +
            "or add the host to MCP.CLIENT.ALLOWED_HOSTS if you trust it");
    }
    return parsed.toString();
}

async function managerOf(manager: EntityManager | null): Promise<EntityManager> {
    return manager ?? (await Database.getInstance()).manager;
}

/** The server [name] of the allowlist when it is active, or McpError "not_allowed" (nothing is contacted). */
export async function findAllowedServer(name: string, manager: EntityManager | null = null): Promise<McpServer> {
    const server = MCP_SERVER_NAME.test(String(name ?? ""))
        ? await (await managerOf(manager)).findOne(McpServer, { where: { name, is_deleted: false } })
        : null;
    if (!server || !server.is_active) {
        throw new McpError("not_allowed", `The MCP server "${String(name ?? "").slice(0, 40)}" is not in the allowlist of Tenshi (or it is not active)`);
    }
    return server;
}

/** A client for [server] (a row of the allowlist), with its credentials, its limits and the SSRF lookup. */
export function remoteClientFor(server: McpServer, send?: McpSend): McpRemoteClient {
    const client = ConfigManager.getInstance().getConfig().MCP.CLIENT;
    const settings = mcpSsrfSettings();
    const { hostname } = new URL(server.url);
    if (isRefusedLiteral(hostname, settings)) {
        throw new McpError("invalid", `The url points to a private or local address (${hostname}): it is not called`);
    }
    const lookup: net.LookupFunction = guardedLookup(settings);
    return new McpRemoteClient({
        url: server.url, headers: authHeadersOf(server), lookup,
        timeoutMs: Math.min(Number(server.timeout_ms) || client.TIMEOUT_MS, client.TIMEOUT_MS),
        maxResponseBytes: client.MAX_RESPONSE_BYTES,
    }, send);
}

/** What a sync found: the definitions kept (allowed tools only), and the tools refused or missing. */
export interface SyncOutcome {
    definitions: ToolDefinition[];
    /** Every tool of the server: whether it is allowed, and why it was refused */
    tools: Array<{ name: string; description: string; allowed: boolean; refused: string | null }>;
    /** Allowed tools the server does not have */
    missing: string[];
}

/** Reads the tools of [server] and checks the ones it allows (the admin service saves the result). */
export async function syncServerTools(server: McpServer, send?: McpSend): Promise<SyncOutcome> {
    await checkServerUrl(server.url);
    const allowed = new Set(allowedToolsOf(server).map(tool => tool.name));
    const remote = await remoteClientFor(server, send).listTools();
    const definitions: ToolDefinition[] = [];
    const tools: SyncOutcome["tools"] = [];
    for (const tool of remote) {
        const checked = checkRemoteTool(tool);
        const name = String(tool?.name ?? "").slice(0, 60);
        const refused = "refused" in checked ? checked.refused : null;
        if ("definition" in checked && allowed.has(checked.definition.name)) definitions.push(checked.definition);
        tools.push({ name, description: String(tool?.description ?? "").slice(0, 300), allowed: allowed.has(name), refused });
    }
    const found = new Set(remote.map(tool => String(tool?.name ?? "")));
    return { definitions, tools, missing: [...allowed].filter(name => !found.has(name)) };
}

/** Writes an action of the client to the audit trail (security event), when there is a database. */
async function auditClient(action: string, server: string, tool: string, context: AIToolContext, changes: Record<string, unknown>): Promise<void> {
    if (Database.current() === null) return;
    const organizationId = currentOrganizationId();
    await recordAudit({
        action, entity: "mcp_server", entityId: server, security: true,
        context: { actorId: context.userId ?? null, actorRole: null, ipAddress: null, requestId: null, ...(organizationId ? { organizationId } : {}) },
        changes: { tool, purpose: context.purpose, run_id: context.runId ?? null, ...changes },
    });
}

/**
 * Calls the tool [toolName] of the server [serverName] with [args] and answers its text (cut to
 * MCP.CLIENT.MAX_RESULT_CHARS). Refuses (McpError, nothing contacted) a server out of the allowlist or a
 * tool it does not allow; a tool that answers isError is an McpError "remote_error" with its text.
 */
export async function callExternalTool(serverName: string, toolName: string, args: Record<string, unknown>, context: AIToolContext,
                                       send?: McpSend): Promise<string> {
    let server: McpServer;
    try {
        server = await findAllowedServer(serverName);
        if (!allowedToolsOf(server).some(tool => tool.name === toolName)) {
            throw new McpError("tool_not_allowed", `The tool "${toolName.slice(0, 40)}" is not one of the allowed tools of the MCP server "${serverName}"`);
        }
        await checkServerUrl(server.url);
    } catch (error) {
        await auditClient("mcp.external_call_refused", serverName, toolName, context, { reason: (error as McpError).code ?? "invalid" });
        throw error;
    }
    const started = Date.now();
    let result: RemoteToolResult;
    try {
        result = await remoteClientFor(server, send).callTool(toolName, args, context.idempotencyKey ?? null);
    } catch (error) {
        await auditClient("mcp.external_tool_called", serverName, toolName, context,
            { ok: false, duration_ms: Date.now() - started, error: (error as McpError).code ?? "failed" });
        throw error;
    }
    const text = cutText(remoteResultText(result), ConfigManager.getInstance().getConfig().MCP.CLIENT.MAX_RESULT_CHARS);
    await auditClient("mcp.external_tool_called", serverName, toolName, context, { ok: !result.isError, duration_ms: Date.now() - started });
    if (result.isError) throw new McpError("remote_error", `The tool answered an error: ${text.slice(0, 500)}`);
    return text;
}

/**
 * The tools of the external servers [servers] (names of the allowlist) for the tool loop and the
 * agents: one AITool per allowed and synced tool, named "<server>__<tool>". A name that is not in the
 * allowlist throws McpError "not_allowed".
 */
export async function externalMcpTools(servers: string[], send?: McpSend): Promise<AITool[]> {
    const tools: AITool[] = [];
    for (const name of [...new Set(servers)]) {
        const server = await findAllowedServer(name);
        const definitions = new Map(definitionsOf(server).map(definition => [definition.name, definition]));
        for (const allowed of allowedToolsOf(server)) {
            const definition = definitions.get(allowed.name);
            if (!definition) continue;
            tools.push({
                definition: {
                    name: `${server.name}${MCP_TOOL_SEPARATOR}${definition.name}`,
                    description: `[external MCP server ${server.name}] ${definition.description}`.slice(0, 1100),
                    parameters: definition.input_schema,
                },
                sideEffects: allowed.approval,
                outside: true,
                sends: true,
                permission: MCP_TOOLS_PERMISSION,
                execute: (args, context) => callExternalTool(server.name, definition.name, args, context, send),
            });
        }
    }
    return tools;
}
