import { randomUUID } from "crypto";
import type { Application } from "express";
import ConfigManager from "tenshi/config/ConfigManager";
import { requestInProcess } from "tenshi/helpers/InProcessRequest";
import { validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { AITool } from "tenshi/ai/tools/ToolLoop";
import { CatalogTool, catalogTools, toolsFor } from "tenshi/mcp/server/McpCatalog";
import { routeCallOf, withoutHidden } from "tenshi/mcp/server/McpToolSchemas";
import JWTObject from "tenshi/objects/JWTObject";
import { identityOfUser } from "tenshi/rbac/UserIdentity";

/*
    3.1.22: the tools of the app for an agent. They are the tools the modules declare for the MCP
    server (mcpTools of defineModule), the ones the person may use: their role has the permission of
    each one, read again on every run. A tool runs its route IN PROCESS as the person
    (requestInProcess), so the permission of the route, the company, the credits, the validations and
    the audit are the ones of any request of that person: an agent can never do more than its person.

        const tools = await appToolsFor(run.user_id, organizationId);
        await orchestrator.runAgent({ name: "worker", prompt: { key: "ai.agents.app_task" }, tools }, task);

    A tool that only reads (readOnly) runs alone; any other one has side effects: the run pauses with
    the exact call (the tool and its arguments) until the person approves or rejects it. The tools of
    /ai itself are never offered (no agent inside an agent), nor the ones declared with forAgents: false.
*/

let application: Application | null = null;

/** The app the tools run their routes in (createApp remembers it). */
export function rememberApplication(app: Application): void {
    application = app;
}

/** Whether a declared tool is offered to the agents. */
export function offeredToAgents(tool: Pick<CatalogTool, "forAgents" | "binding">): boolean {
    return tool.forAgents !== false && !/^\/ai(\/|$)/.test(tool.binding.path);
}

/** The tools of the app the user [userId] may use in [organizationId] (none when the app or the person is not there). */
export async function appToolsFor(userId: string | null | undefined, organizationId: string | null): Promise<AITool[]> {
    if (application === null || !userId) return [];
    const identity = await identityOfUser(userId, organizationId);
    if (identity === null) return [];
    return (await toolsFor(identity, null)).filter(offeredToAgents).map(tool => appTool(tool, identity));
}

/** The operation a tool of the app runs ("POST /organization_invitation/add"), or null when it is not one. */
export function operationOfTool(name: string): string | null {
    const tool = catalogTools().find(candidate => candidate.name === name);
    return tool ? `${tool.binding.method.toUpperCase()} ${tool.binding.path}` : null;
}

/**
 * The error of a route for the model, as MCP gives it (status message and detail), so it can explain it or try something
 * else ("Validations Error: Unknown role code: use one of the codes of GET /roles").
 */
export function errorTextOf(status: number, body: any): string {
    const reason = body && typeof body === "object"
        ? [body.status?.message, typeof body.info === "string" ? body.info : null].filter(Boolean).join(": ")
        : "";
    return reason !== "" ? reason : `HTTP ${status}`;
}

/** One declared tool as a tool of the tool loop, run as [identity]. */
function appTool(tool: CatalogTool, identity: JWTObject): AITool {
    return {
        definition: { name: tool.name, description: tool.description, parameters: tool.binding.inputSchema },
        sideEffects: tool.readOnly !== true,
        permission: tool.permission,
        execute: async (args, context) => {
            const values = args !== null && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
            const problems = validateJsonSchema(values, tool.binding.inputSchema);
            if (problems.length > 0) return { ok: false, error: `Invalid arguments: ${problems.slice(0, 5).join("; ")}` };
            const settings = ConfigManager.getInstance().getConfig().MCP.SERVER;
            const call = routeCallOf(tool.binding, values, tool.fixed ?? {});
            const answer = await requestInProcess(application as Application, {
                method: call.method, path: call.path, query: call.query, body: call.body, identity,
                ipAddress: "agent", requestId: context.idempotencyKey ?? randomUUID(),
            }, settings.TIMEOUT_MS);
            const ok = answer.status >= 200 && answer.status < 300;
            const body = answer.body as any;
            const result = ok ? withoutHidden(body !== null && typeof body === "object" && "data" in body ? body.data : body, tool.hidden ?? [])
                : { error: errorTextOf(answer.status, body).slice(0, 300) };
            const text = JSON.stringify(result ?? null);
            return { ok, status: answer.status, result: text.length > settings.MAX_RESULT_CHARS ? `${text.slice(0, settings.MAX_RESULT_CHARS)}…` : result };
        },
    };
}
