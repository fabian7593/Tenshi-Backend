import { EntityManager } from "typeorm";
import { config } from "@TenshiJS/index";
import { McpServer } from "@TenshiJS/entity/McpServer";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { isDuplicateKeyError } from "@TenshiJS/queue/JobRepository";
import { McpError } from "@TenshiJS/mcp/McpErrors";
import type { McpSend } from "@TenshiJS/mcp/client/McpRemoteClient";
import {
    allowedToolsOf, checkServerUrl, definitionsOf, encryptCredentials, syncServerTools, SyncOutcome,
} from "@TenshiJS/mcp/client/McpServerDirectory";
import { ServerInput } from "@TenshiJS/builtin/mcp/validations/McpValidations";

/*
    The allowlist of the external MCP servers (module mcp), managed by an admin (mcp.manage).

      - the URL passes the SSRF checks when it is saved (and again before every call);
      - the credentials are encrypted with MCP.ENCRYPTION_KEY (bound to the name of the server) and NEVER
        answered; sending them again replaces them, null removes them;
      - the allowed tools say which tools Tenshi may call and which ones need the approval of a person;
      - a sync (POST /mcp/servers/:id/sync) reads tools/list and keeps the checked definitions of the
        allowed tools; changing the URL forgets them (another server needs another review), and a tool
        added to the list is offered after the next sync;
      - phase 4: a sync also keeps the list of every tool the server offered (remote_tools: name, description,
        why it was refused), so the admin chooses the allowed ones among them; a server may start with none;
      - removing a server is a logical delete: Tenshi stops calling it at once, the row stays;
      - every change is one transaction with a security event of the audit trail (never the credentials).
*/

/** The credentials a server with [authType] needs: none for "none", a secret for the others. */
function needsCredentials(authType: string): boolean {
    return authType !== "none";
}

export class McpServerAdminService {

    /** [send] replaces the HTTP of the client (tests). */
    constructor(private readonly send?: McpSend) {}

    async list(page: number, size: number): Promise<{ rows: McpServer[]; total: number }> {
        return withTransaction(async (manager) => {
            const [rows, total] = await manager.findAndCount(McpServer, {
                where: { is_deleted: false }, order: { name: "ASC" }, skip: (page - 1) * size, take: size,
            });
            return { rows, total };
        });
    }

    async get(id: number): Promise<McpServer> {
        return withTransaction(manager => this.found(manager, id, false));
    }

    /** The server [id] (McpError "not_found" when it does not exist or was removed); with [lock], its row stays locked. */
    private async found(manager: EntityManager, id: number, lock: boolean): Promise<McpServer> {
        const server = await manager.findOne(McpServer, { where: { id, is_deleted: false }, ...(lock ? { lock: { mode: "pessimistic_write" as const } } : {}) });
        if (!server) throw new McpError("not_found", "The MCP server does not exist");
        return server;
    }

    private audit(manager: EntityManager, action: string, server: McpServer, changes: Record<string, unknown>, context: EventContext): Promise<void> {
        return recordAudit({ action, entity: "mcp_server", entityId: server.id, security: true, context, changes: { name: server.name, ...changes } }, manager);
    }

    async create(input: ServerInput, context: EventContext): Promise<McpServer> {
        const authType = input.authType ?? "none";
        this.checkAuth(authType, input.authHeader ?? null, input.credentials ?? null);
        const url = await checkServerUrl(input.url);
        const now = new Date();
        try {
            return await withTransaction(async (manager) => {
                if (await manager.findOne(McpServer, { where: { name: input.name! } })) {
                    throw new McpError("conflict", `An MCP server named "${input.name}" already exists (a removed one keeps its name)`);
                }
                const server = await manager.save(McpServer, Object.assign(new McpServer(), {
                    name: input.name, url, description: input.description ?? null, auth_type: authType,
                    auth_header: authType === "header" ? input.authHeader : null,
                    credentials_encrypted: needsCredentials(authType) ? encryptCredentials(input.name!, input.credentials!) : null,
                    tools: JSON.stringify(input.tools ?? []), tool_definitions: null, remote_tools: null, synced_date: null,
                    timeout_ms: input.timeoutMs ?? config.MCP.CLIENT.TIMEOUT_MS, is_active: input.isActive ?? true,
                    user_id: context.actorId, is_deleted: false, created_date: now,
                }));
                await this.audit(manager, "mcp_server.created", server, {
                    url, auth_type: authType, tools: allowedToolsOf(server), is_active: server.is_active,
                }, context);
                return server;
            });
        } catch (error) {
            if (isDuplicateKeyError(error)) throw new McpError("conflict", `An MCP server named "${input.name}" already exists`);
            throw error;
        }
    }

    async update(id: number, input: ServerInput, context: EventContext): Promise<McpServer> {
        const url = input.url !== undefined ? await checkServerUrl(input.url) : undefined;
        return withTransaction(async (manager) => {
            const server = await this.found(manager, id, true);
            const authType = input.authType ?? server.auth_type;
            const authHeader = input.authHeader !== undefined ? input.authHeader : server.auth_header;
            const changes: Record<string, unknown> = {};
            const set = (field: keyof McpServer, value: unknown, shown: unknown = value) => {
                (server as any)[field] = value;
                changes[field] = shown;
            };
            if (url !== undefined && url !== server.url) {
                set("url", url);
                // Another server needs another review of its tools
                set("tool_definitions", null, "forgotten");
                set("remote_tools", null, "forgotten");
                set("synced_date", null);
            }
            if (input.description !== undefined) set("description", input.description);
            if (input.authType !== undefined || input.authHeader !== undefined || input.credentials !== undefined) {
                // A secret sent now, or the one the server keeps ("kept")
                const secret = input.credentials !== undefined ? input.credentials : server.credentials_encrypted ? "kept" : null;
                this.checkAuth(authType, authHeader ?? null, secret);
                set("auth_type", authType);
                set("auth_header", authType === "header" ? authHeader : null);
                if (!needsCredentials(authType)) set("credentials_encrypted", null, "removed");
                else if (input.credentials) set("credentials_encrypted", encryptCredentials(server.name, input.credentials), "changed");
            }
            if (input.tools !== undefined) {
                set("tools", JSON.stringify(input.tools), input.tools);
                // Only the definitions of the tools still allowed stay (a new one is offered after a sync)
                const allowed = new Set(input.tools.map(tool => tool.name));
                if (server.tool_definitions !== null) {
                    server.tool_definitions = JSON.stringify(definitionsOf(server).filter(definition => allowed.has(definition.name)));
                }
            }
            if (input.timeoutMs !== undefined) set("timeout_ms", input.timeoutMs);
            if (input.isActive !== undefined) set("is_active", input.isActive);
            server.updated_date = new Date();
            await manager.save(McpServer, server);
            await this.audit(manager, "mcp_server.updated", server, changes, context);
            return server;
        });
    }

    /** Removes [id] from the allowlist (logical delete: Tenshi stops calling it at once). */
    async remove(id: number, context: EventContext): Promise<McpServer> {
        return withTransaction(async (manager) => {
            const server = await this.found(manager, id, true);
            server.is_deleted = true;
            server.is_active = false;
            server.updated_date = new Date();
            await manager.save(McpServer, server);
            await this.audit(manager, "mcp_server.deleted", server, {}, context);
            return server;
        });
    }

    /** Reads the tools of [id] and keeps the checked definitions of its allowed tools. */
    async sync(id: number, context: EventContext): Promise<{ server: McpServer; outcome: SyncOutcome }> {
        const current = await this.get(id);
        // The server is called outside the transaction: a slow server never holds a row locked
        const outcome = await syncServerTools(current, this.send);
        const server = await withTransaction(async (manager) => {
            const locked = await this.found(manager, id, true);
            if (locked.url !== current.url) {
                throw new McpError("conflict", "The URL of the server changed during the sync: sync it again");
            }
            // Only the tools still allowed (the list may have changed during the sync)
            const allowed = new Set(allowedToolsOf(locked).map(tool => tool.name));
            locked.tool_definitions = JSON.stringify(outcome.definitions.filter(definition => allowed.has(definition.name)));
            locked.remote_tools = JSON.stringify(outcome.tools.map(tool => ({ name: tool.name, description: tool.description, refused: tool.refused })));
            locked.synced_date = new Date();
            locked.updated_date = locked.synced_date;
            await manager.save(McpServer, locked);
            await this.audit(manager, "mcp_server.synced", locked, {
                offered: outcome.definitions.map(definition => definition.name), missing: outcome.missing,
                refused: outcome.tools.filter(tool => tool.allowed && tool.refused !== null).map(tool => ({ name: tool.name, reason: tool.refused })),
            }, context);
            return locked;
        });
        return { server, outcome };
    }

    /** The authentication must be complete: a header name for "header", a secret for every kind but "none". */
    private checkAuth(authType: string, authHeader: string | null, credentials: string | null): void {
        if (authType === "header" && !authHeader) throw new McpError("invalid", "auth_type \"header\" needs auth_header (the name of the header of the secret)");
        if (needsCredentials(authType) && !credentials) throw new McpError("invalid", `auth_type "${authType}" needs credentials (the secret of the server)`);
        if (!needsCredentials(authType) && credentials && credentials !== "kept") throw new McpError("invalid", "auth_type \"none\" takes no credentials");
    }
}
