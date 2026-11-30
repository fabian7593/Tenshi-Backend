import { McpToken } from "@TenshiJS/entity/McpToken";
import { McpServer } from "@TenshiJS/entity/McpServer";
import { scopeOf } from "@TenshiJS/mcp/server/McpTokens";
import { allowedToolsOf, definitionsOf, SyncOutcome } from "@TenshiJS/mcp/client/McpServerDirectory";

/*
    The answers of the module mcp. What is secret never leaves: a token is answered only
    once, when it is created (tokenToResponse never has it, nor its hash), and the credentials of an
    external server are NEVER answered (has_credentials only says whether there are some).
*/

/** An MCP token without its secret. */
export function tokenToResponse(token: McpToken, now: Date = new Date()) {
    const revoked = token.revoked_date !== null && token.revoked_date !== undefined;
    const expired = new Date(token.expires_at).getTime() <= now.getTime();
    return {
        id: token.id,
        name: token.name,
        token_prefix: token.token_prefix,
        tools: scopeOf(token),
        organization_id: token.organization_id ?? null,
        status: revoked ? "revoked" : expired ? "expired" : "active",
        expires_at: token.expires_at,
        last_used_at: token.last_used_at ?? null,
        revoked_date: token.revoked_date ?? null,
        created_date: token.created_date,
    };
}

/** An external server of the allowlist, without its credentials. */
export function serverToResponse(server: McpServer) {
    const definitions = new Map(definitionsOf(server).map(definition => [definition.name, definition]));
    return {
        id: server.id,
        name: server.name,
        url: server.url,
        description: server.description ?? null,
        auth_type: server.auth_type,
        auth_header: server.auth_header ?? null,
        has_credentials: Boolean(server.credentials_encrypted),
        tools: allowedToolsOf(server).map(tool => ({
            name: tool.name, approval: tool.approval, synced: definitions.has(tool.name),
            description: definitions.get(tool.name)?.description ?? null,
        })),
        synced_date: server.synced_date ?? null,
        timeout_ms: Number(server.timeout_ms),
        is_active: Boolean(server.is_active),
        created_date: server.created_date,
        updated_date: server.updated_date ?? null,
    };
}

/** What a sync of a server found. */
export function syncToResponse(server: McpServer, outcome: SyncOutcome) {
    return { server: serverToResponse(server), remote_tools: outcome.tools, missing: outcome.missing };
}
