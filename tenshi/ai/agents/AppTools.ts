import { randomUUID } from "crypto";
import type { Application } from "express";
import ConfigManager from "tenshi/config/ConfigManager";
import { requestInProcess } from "tenshi/helpers/InProcessRequest";
import { validateJsonSchema } from "tenshi/ai/json/JsonSchema";
import { AITool } from "tenshi/ai/tools/ToolLoop";
import { fittingTools } from "tenshi/ai/agents/FittingTools";
import { CatalogTool, catalogTools, toolsFor } from "tenshi/mcp/server/McpCatalog";
import { answerForAgent, routeCallOf } from "tenshi/mcp/server/McpToolSchemas";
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

/** Which tools of the app are wanted. */
export interface AppToolsOptions {
    /** Only the ones this says yes to (the chat: only the ones that read) */
    accepts?: (tool: CatalogTool) => boolean;
    /** What the person asked: with more tools than AI.AGENTS.MAX_TOOLS, only the ones that fit it best */
    request?: string;
}

/** The tools of the app the user [userId] may use in [organizationId] (none when the app or the person is not there). */
export async function appToolsFor(userId: string | null | undefined, organizationId: string | null, options: AppToolsOptions = {}): Promise<AITool[]> {
    if (application === null || !userId) return [];
    const identity = await identityOfUser(userId, organizationId);
    if (identity === null) return [];
    const tools = (await toolsFor(identity, null)).filter(tool => offeredToAgents(tool) && (options.accepts?.(tool) ?? true));
    const { MAX_TOOLS } = ConfigManager.getInstance().getConfig().AI.AGENTS;
    return (await fittingTools(tools, options.request ?? "", MAX_TOOLS)).map(tool => appTool(tool, identity));
}

/** 3.1.27: [text] without the routes it names ("GET /me/credits/packs"), each one with its parentheses. */
export function withoutRoutes(text: string): string {
    const route = "(?:GET|POST|PUT|PATCH|DELETE)(?:\\|[A-Z]+)* \\/[\\w\\/:{}.?=&-]*";
    return text.replace(new RegExp(`\\s*\\([^()]*${route}[^()]*\\)`, "g"), "").replace(new RegExp(`(?:\\s*[:,;]|\\s+(?:with|of|in|at|to|use|see))?\\s*${route}`, "g"), "").trim();
}

/** The operation a tool of the app runs ("POST /organization_invitation/add"), or null when it is not one. */
export function operationOfTool(name: string): string | null {
    const tool = catalogTools().find(candidate => candidate.name === name);
    return tool ? `${tool.binding.method.toUpperCase()} ${tool.binding.path}` : null;
}

/**
 * The error of a route for the model, as MCP gives it (status message and detail), so it can explain it or try something
 * else. 3.1.27: without the routes a message for developers names ("... buy a pack (GET /me/credits/packs)"): the model would
 * tell them to the person, who does not know what they are.
 */
export function errorTextOf(status: number, body: any): string {
    const reason = body && typeof body === "object"
        ? [body.status?.message, typeof body.info === "string" ? body.info : null].filter(Boolean).join(": ")
        : "";
    return reason !== "" ? withoutRoutes(reason) : `HTTP ${status}`;
}

/**
 * 3.1.26: a small model repeats a filter as the text to look for ({ role_code: "admin", q: "admin" }), and nobody is called
 * "admin": the text goes, the filter stays.
 */
export function withoutRepeatedSearch(values: Record<string, unknown>): Record<string, unknown> {
    const { q, ...others } = values;
    const same = (value: unknown) => typeof value === "string" && typeof q === "string" && value.trim().toLowerCase() === q.trim().toLowerCase();
    return Object.values(others).some(same) ? others : values;
}

/**
 * 3.1.26: [values] without the text to look for, when another filter stays (null: there is nothing to widen). A small model writes
 * the word of the person as the text ({ role_code: "admin", q: "administrador" }) and then answers that there is nobody.
 */
export function withoutSearch(values: Record<string, unknown>): Record<string, unknown> | null {
    const { q, ...others } = values;
    const given = (value: unknown) => value !== undefined && value !== null && value !== "";
    return given(q) && Object.values(others).some(given) ? others : null;
}

/** The answer of a list without rows (see answerForAgent). */
function isEmptyAnswer(result: unknown): boolean {
    const rows = Array.isArray(result) ? result : (result as { rows?: unknown } | null)?.rows;
    return Array.isArray(rows) && rows.length === 0;
}

/** One declared tool as a tool of the tool loop, run as [identity]. */
function appTool(tool: CatalogTool, identity: JWTObject): AITool {
    return {
        definition: { name: tool.name, description: tool.description, parameters: tool.binding.inputSchema },
        sideEffects: tool.readOnly !== true,
        permission: tool.permission,
        execute: async (args, context) => {
            const given = args !== null && typeof args === "object" && !Array.isArray(args) ? args as Record<string, unknown> : {};
            const values = tool.readOnly === true ? withoutRepeatedSearch(given) : given;
            const problems = validateJsonSchema(values, tool.binding.inputSchema);
            if (problems.length > 0) return { ok: false, error: `Invalid arguments: ${problems.slice(0, 5).join("; ")}` };
            const settings = ConfigManager.getInstance().getConfig().MCP.SERVER;
            const ask = async (sent: Record<string, unknown>) => {
                const call = routeCallOf(tool.binding, sent, tool.fixed ?? {});
                const answer = await requestInProcess(application as Application, {
                    method: call.method, path: call.path, query: call.query, body: call.body, identity,
                    ipAddress: "agent", requestId: context.idempotencyKey ?? randomUUID(),
                }, settings.TIMEOUT_MS);
                const ok = answer.status >= 200 && answer.status < 300;
                const body = answer.body as any;
                return { ok, answer, result: ok ? answerForAgent(body, tool, tool.readOnly === true ? sent : {})
                    : { error: errorTextOf(answer.status, body).slice(0, 300) } };
            };
            let { ok, answer, result } = await ask(values);
            const wider = tool.readOnly === true && ok && isEmptyAnswer(result) ? withoutSearch(values) : null;
            if (wider !== null) {
                const again = await ask(wider);
                if (again.ok && !isEmptyAnswer(again.result)) {
                    ({ ok, answer } = again);
                    result = { rows: again.result, note: `Nothing matches q=${String(values.q).slice(0, 60)}; these are the ones that match the other arguments.` };
                }
            }
            const text = JSON.stringify(result ?? null);
            return { ok, status: answer.status, result: text.length > settings.MAX_RESULT_CHARS ? `${text.slice(0, settings.MAX_RESULT_CHARS)}…` : result };
        },
    };
}
