import type { Application } from "express";
import ConfigManager from "tenshi/config/ConfigManager";
import JWTObject from "tenshi/objects/JWTObject";
import { EventContext } from "tenshi/events/TenshiEvents";
import { recordAudit } from "tenshi/audit/AuditRecorder";
import { validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { prompts } from "tenshi/ai/prompts/PromptRegistry";
import { PromptError } from "tenshi/ai/prompts/PromptTemplate";
import { requestInProcess } from "tenshi/helpers/InProcessRequest";
import { errorReferenceText, maskSecretsForLog, newErrorReference } from "tenshi/utils/httpUtils";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import {
    cutText, isJsonRpcRequest, isNotification, JSON_RPC_ERRORS, JsonRpcRequest, JsonRpcResponse, McpToolResult,
    negotiateProtocolVersion, rpcError, rpcResult, textResult,
} from "tenshi/mcp/McpProtocol";
import { CatalogTool, catalogTools, inScope, promptsFor, toolDescriptor, toolsFor } from "tenshi/mcp/server/McpCatalog";
import { routeCallOf, withOnlyFields, withoutHidden } from "tenshi/mcp/server/McpToolSchemas";
import { identityCan } from "tenshi/rbac/UserIdentity";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { clientNameOf, McpTokenRepository } from "tenshi/mcp/server/McpTokens";

/*
    The MCP server of Tenshi: what POST /mcp does with one JSON-RPC message of an MCP client
    whose token was already checked (McpTokens.ts).

      initialize       the revision of the protocol, what the server offers (tools, prompts), its name
      ping             {}
      tools/list       the tools the user may use (McpCatalog.ts)
      tools/call       runs the route of the tool IN PROCESS with the identity of the token (its
                       permission, tenant, credits, validations and audit apply), and answers what the
                       route answered: its data, or isError with its message
      prompts/list     the prompts of the registry the modules offer and the user may read
      prompts/get      one of them rendered with the arguments
      notifications    no answer

    Every tool call is written to the audit trail as a security event (mcp.tool_called, also when it
    fails, with the names of the arguments and never their values), and so is every refused one
    (mcp.tool_denied). The server keeps no session: every request carries its token (a cluster needs
    nothing shared).
*/

/** Who calls, as the endpoint checked it. */
export interface McpCaller {
    tokenId: number;
    identity: JWTObject;
    /** The tools of the token (null: every tool the user may use) */
    scope: string[] | null;
    /** The context of the outer request (who, IP, request id, organization) */
    context: EventContext;
}

/** The audited actions of the MCP server and client (the module mcp declares them). */
export const MCP_AUDITED_ACTIONS: ReadonlyArray<string> = Object.freeze([
    "mcp.token_created", "mcp.token_revoked", "mcp.auth_failed", "mcp.tool_called", "mcp.tool_denied", "mcp.organization_changed",
    "mcp_server.created", "mcp_server.updated", "mcp_server.deleted", "mcp_server.synced",
    "mcp.external_tool_called", "mcp.external_call_refused",
]);

/** The name and version the server says it is (the name of the company of the configuration). */
function serverInfo(): { name: string; version: string } {
    const config = ConfigManager.getInstance().getConfig();
    return { name: String(config.COMPANY?.NAME || "tenshi"), version: config.OPENAPI.VERSION || "1.0.0" };
}

/** The text a model reads from the answer of a route: its data (and pagination), or why it failed. */
export function toolResultOf(status: number, body: any, maxChars: number): McpToolResult {
    const ok = status >= 200 && status < 300;
    if (ok) {
        const payload = body && typeof body === "object" && "data" in body
            ? (body.pagination ? { data: body.data, pagination: body.pagination } : body.data)
            : body;
        return textResult(cutText(typeof payload === "string" ? payload : JSON.stringify(payload ?? null), maxChars));
    }
    const reason = body && typeof body === "object"
        ? [body.status?.message, typeof body.info === "string" ? body.info : null].filter(Boolean).join(": ")
        : String(body ?? "");
    return textResult(cutText(`The route answered ${status}${reason ? ` (${reason})` : ""}`, maxChars), true);
}

export class McpEndpoint {

    constructor(private readonly app: Application) {}

    /** The answer of [message] (null for a notification). */
    async handle(message: unknown, caller: McpCaller): Promise<JsonRpcResponse | null> {
        if (!isJsonRpcRequest(message)) {
            return rpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, "Not a JSON-RPC 2.0 request (one message per request: batches are not supported)");
        }
        if (isNotification(message)) return null;
        const id = message.id ?? null;
        try {
            switch (message.method) {
                case "initialize":
                    await this.recordClient(message, caller);
                    return rpcResult(id, this.initialize(message));
                case "ping":
                    return rpcResult(id, {});
                case "tools/list":
                    return rpcResult(id, { tools: (await toolsFor(caller.identity, caller.scope)).map(toolDescriptor) });
                case "tools/call":
                    return await this.callTool(message, caller);
                case "prompts/list":
                    return rpcResult(id, { prompts: await this.listPrompts(caller) });
                case "prompts/get":
                    return await this.getPrompt(message, caller);
                default:
                    return rpcError(id, JSON_RPC_ERRORS.METHOD_NOT_FOUND, `Unknown method: ${message.method.slice(0, 100)}`);
            }
        } catch (error) {
            // Never the details: they go to the log with a reference, and the client gets the reference
            const reference = newErrorReference();
            await insertLogBackend(`mcp:${message.method.slice(0, 60)}`, "McpEndpoint",
                `[ref ${reference}] ${maskSecretsForLog(String((error as any)?.message ?? error))}`, 500, "ERROR", null, null);
            return rpcError(id, JSON_RPC_ERRORS.INTERNAL_ERROR, `The request failed. ${errorReferenceText(reference)}`);
        }
    }

    /** Phase 4: where the token is used (the name its client gives), for "Connect your AI". Never stops the hello. */
    private async recordClient(message: JsonRpcRequest, caller: McpCaller): Promise<void> {
        const client = clientNameOf(message.params);
        const database = Database.current();
        if (client === null || database === null) return;
        try {
            await new McpTokenRepository(database.manager).recordClient(caller.tokenId, client, new Date());
        } catch {
            // Only a detail of the screen: the client still connects
        }
    }

    private initialize(message: JsonRpcRequest): Record<string, unknown> {
        return {
            protocolVersion: negotiateProtocolVersion(message.params?.protocolVersion),
            capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
            serverInfo: serverInfo(),
            instructions: "The tools of this server run the routes of the application with the permissions of your account.",
        };
    }

    //*************************************** */
    //   Tools
    //*************************************** */

    private async callTool(message: JsonRpcRequest, caller: McpCaller): Promise<JsonRpcResponse> {
        const id = message.id ?? null;
        const name = String(message.params?.name ?? "");
        const args = message.params?.arguments ?? {};
        const tool = catalogTools().find(candidate => candidate.name === name);
        if (!tool) {
            return rpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, `Unknown tool: ${name.slice(0, 100)}`);
        }
        const refusal = !inScope(caller.scope, tool.name) ? "scope" : !(await identityCan(caller.identity, tool.permission)) ? "permission" : null;
        if (refusal !== null) {
            await this.audit("mcp.tool_denied", caller, tool.name, { reason: refusal, permission: tool.permission });
            return rpcError(id, JSON_RPC_ERRORS.FORBIDDEN, refusal === "scope"
                ? `The MCP token cannot use the tool ${tool.name} (it is not in its tools)`
                : `You do not have the permission ${tool.permission} that the tool ${tool.name} needs`);
        }
        if (args === null || typeof args !== "object" || Array.isArray(args)) {
            return rpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, "arguments must be an object");
        }
        const problems = validateJsonSchema(args, tool.binding.inputSchema);
        if (problems.length > 0) {
            return rpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, `Invalid arguments: ${problems.slice(0, 10).join("; ")}`);
        }
        return rpcResult(id, await this.runTool(tool, args, caller));
    }

    /** Runs the route of [tool] in process, audits it and answers its result. */
    private async runTool(tool: CatalogTool, args: Record<string, unknown>, caller: McpCaller): Promise<McpToolResult> {
        const settings = ConfigManager.getInstance().getConfig().MCP.SERVER;
        const call = routeCallOf(tool.binding, args, tool.fixed ?? {});
        const started = Date.now();
        let status = 500;
        let result: McpToolResult;
        try {
            const answer = await requestInProcess(this.app, {
                method: call.method, path: call.path, query: call.query, body: call.body, identity: caller.identity,
                ipAddress: caller.context.ipAddress ?? "unknown_ip", requestId: caller.context.requestId,
            }, settings.TIMEOUT_MS);
            status = answer.status;
            const body = withoutHidden(answer.body, tool.hidden ?? []) as any;
            const read = tool.fields !== undefined && answer.status < 300 && body !== null && typeof body === "object" && "data" in body
                ? { ...body, data: withOnlyFields(body.data, tool.fields) } : body;
            result = toolResultOf(answer.status, read, settings.MAX_RESULT_CHARS);
        } catch (error) {
            result = textResult(maskSecretsForLog(String((error as any)?.message ?? error)).slice(0, 300), true);
            status = 504;
        }
        await this.audit("mcp.tool_called", caller, tool.name, {
            operation: tool.operation, status, ok: result.isError !== true, arguments: Object.keys(args).sort(), duration_ms: Date.now() - started,
        });
        return result;
    }

    //*************************************** */
    //   Prompts
    //*************************************** */

    private async listPrompts(caller: McpCaller): Promise<Array<Record<string, unknown>>> {
        const listed: Array<Record<string, unknown>> = [];
        for (const prompt of await promptsFor(caller.identity)) {
            try {
                const { version } = await prompts.get(prompt.key).resolve({ userId: caller.identity.id, role: caller.identity.role });
                listed.push({
                    name: prompt.key, description: prompt.description,
                    arguments: version.variables.map(variable => ({ name: variable.name, required: true })),
                });
            } catch {
                // A prompt without a published version is not offered
            }
        }
        return listed;
    }

    private async getPrompt(message: JsonRpcRequest, caller: McpCaller): Promise<JsonRpcResponse> {
        const id = message.id ?? null;
        const name = String(message.params?.name ?? "");
        const prompt = (await promptsFor(caller.identity)).find(candidate => candidate.key === name);
        if (!prompt) return rpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, `Unknown prompt: ${name.slice(0, 100)}`);
        const values = message.params?.arguments ?? {};
        if (values === null || typeof values !== "object" || Array.isArray(values)) {
            return rpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, "arguments must be an object");
        }
        try {
            const rendered = await prompts.get(prompt.key).render(values, { userId: caller.identity.id, role: caller.identity.role });
            return rpcResult(id, {
                description: prompt.description,
                messages: [{ role: "user", content: { type: "text", text: rendered.text } }],
            });
        } catch (error) {
            if (error instanceof PromptError) return rpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, error.message);
            throw error;
        }
    }

    /** A security event of the audit trail (always written). */
    private audit(action: string, caller: McpCaller, tool: string, changes: Record<string, unknown>): Promise<void> {
        return recordAudit({ action, entity: "mcp_tool", entityId: tool, security: true, context: caller.context, changes: { token_id: caller.tokenId, ...changes } });
    }
}
