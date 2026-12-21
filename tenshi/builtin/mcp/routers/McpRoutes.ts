import { NextFunction } from "express";
import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { noProbe } from "@TenshiJS/openapi/RouteProbe";
import { MCP_CONNECT_PERMISSION } from "@TenshiJS/mcp/server/McpTokens";
import { MCP_ORGANIZATION_PERMISSION } from "@TenshiJS/mcp/server/McpOrganizationAccess";
import McpProtocolController from "@TenshiJS/builtin/mcp/controllers/McpProtocolController";
import McpTokenController from "@TenshiJS/builtin/mcp/controllers/McpTokenController";

/** Where the MCP server of Tenshi listens (MCP_ROUTES_WITHOUT_JWT). */
export const MCP_PATH = "/mcp";

/**
 * Tenshi as an MCP server (module mcp).
 *
 *   POST   /mcp               one JSON-RPC message of an MCP client (Streamable HTTP); Authorization: Bearer tmcp_...
 *   GET    /mcp               405: no stream from the server        DELETE /mcp   405: no sessions
 *   GET    /mcp/tools         the tools and prompts my role may use over MCP                  (mcp.connect)
 *   GET    /mcp/tokens        my MCP tokens (never the token itself)                         (mcp.connect)
 *   POST   /mcp/tokens        { name, tools?, expires_in_days? } -> the token, shown once     (mcp.connect)
 *   DELETE /mcp/tokens/:id    revokes one of my tokens                                        (mcp.connect)
 *   GET    /mcp/connect       phase 4: the address, the limits and the switch of my company   (mcp.connect)
 *   GET    /mcp/organization  phase 4: whether the people of my company may connect their AI (mcp.organization)
 *   PUT    /mcp/organization  { tokens_allowed }                                              (mcp.organization)
 *
 * Multi-tenant, the tokens listed and revoked are the ones of the company of the session.
 *
 * POST /mcp is a protocol route: public for the security middleware (its MCP token is checked by its
 * first step), limited per user by MCP.SERVER.RATE_LIMIT, and never probed by the OpenAPI generator.
 */
class McpRoutes extends GenericRoutes {
    private readonly protocol = new McpProtocolController();

    constructor() {
        super(new McpTokenController(), MCP_PATH);
    }

    /** The request handler of a route of a user who connects MCP clients. */
    private handler(req: Request, res: Response, method: string, permission: string = MCP_CONNECT_PERMISSION): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(permission).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as McpTokenController;
        // Read on every request: a change of MCP.SERVER.RATE_LIMIT applies without a restart
        const limit = routeRateLimit("mcp", () => config.MCP.SERVER.RATE_LIMIT);

        this.describe("post", base, {
            summary: "The MCP server of Tenshi: one JSON-RPC 2.0 message of an MCP client (Streamable HTTP)",
            description: "Authorization: Bearer <MCP token of POST /mcp/tokens> (no JWT nor API key). Methods: initialize, ping, tools/list, " +
                "tools/call, prompts/list, prompts/get. The answer is one JSON-RPC message (202 without a body for a notification).",
            headers: {
                Authorization: { description: "Bearer tmcp_... (an MCP token)", example: "Bearer {{mcp_token}}" },
                "MCP-Protocol-Version": { description: "The revision of the protocol (2025-06-18)", required: false, example: "2025-06-18" },
            },
            body: { type: "object", required: ["jsonrpc", "method"], properties: {
                jsonrpc: { type: "string", enum: ["2.0"] }, id: { type: ["string", "integer"] }, method: { type: "string" }, params: { type: "object" },
            } },
            example: { jsonrpc: "2.0", id: 1, method: "tools/list" },
            response: { type: "object", description: "A JSON-RPC 2.0 answer (result or error)" },
        });
        this.router.post(base,
            (req: Request, res: Response, next: NextFunction) => this.protocol.authenticate(req, res, next),
            limit,
            noProbe((req: Request, res: Response) => this.protocol.message(req, res)));

        this.describe("get", base, { summary: "Not used: the MCP server of Tenshi keeps no stream (405)" });
        this.router.get(base, noProbe((req: Request, res: Response) => this.protocol.notAllowed(req, res)));
        this.describe("delete", base, { summary: "Not used: the MCP server of Tenshi keeps no session (405)" });
        this.router.delete(base, noProbe((req: Request, res: Response) => this.protocol.notAllowed(req, res)));

        this.router.get(`${base}/tools`, (req: Request, res: Response) => controller().tools(this.handler(req, res, "getMcpTools")));
        this.router.get(`${base}/tokens`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getMcpTokens")));
        this.router.post(`${base}/tokens`, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertMcpToken")));
        this.router.delete(`${base}/tokens/:id`, (req: Request, res: Response) => controller().revoke(this.handler(req, res, "revokeMcpToken")));
        this.router.get(`${base}/connect`, (req: Request, res: Response) => controller().connect(this.handler(req, res, "getMcpConnect")));
        this.router.get(`${base}/organization`, (req: Request, res: Response) =>
            controller().organization(this.handler(req, res, "getMcpOrganization", MCP_ORGANIZATION_PERMISSION)));
        this.router.put(`${base}/organization`, (req: Request, res: Response) =>
            controller().setOrganization(this.handler(req, res, "updateMcpOrganization", MCP_ORGANIZATION_PERMISSION)));

        this.describe("get", `${base}/tools`, { summary: "The tools and prompts my role may use with an MCP client (what tools/list and prompts/list answer)" });
        this.describe("get", `${base}/tokens`, { summary: "My MCP tokens (never the token itself: only its start); with companies, the ones of the company of the session" });
        this.describe("post", `${base}/tokens`, {
            summary: "A new MCP token for an MCP client: it is answered once (token), copy it then",
            description: "tools limits the token to some tools (GET /mcp/tools); without it, every tool your role may use. It ends on " +
                "expires_at, or after expires_in_days days (MCP.SERVER.TOKEN_DAYS at most). It stops when it is revoked, when your account is not active " +
                "and when you close all your sessions. With companies it works only in the company of the session, and not while that company turns it off.",
            body: { type: "object", required: ["name"], properties: {
                name: { type: "string", description: "A name for the MCP client (\"My assistant\")" },
                tools: { type: "array", items: { type: "string" } },
                expires_in_days: { type: "integer", minimum: 1 },
                expires_at: { type: "string", format: "date-time", description: "The end date, at most MCP.SERVER.TOKEN_DAYS days ahead (instead of expires_in_days)" },
            } },
            example: { name: "My assistant", tools: ["ai_chat"], expires_in_days: 30 },
        });
        this.describe("delete", `${base}/tokens/:id`, { summary: "Revokes one of my MCP tokens: it stops working at once" });
        this.describe("get", `${base}/connect`, {
            summary: "What \"Connect your AI\" needs: the address of the MCP server, the most days and tokens, my tokens that work, the switch of my company",
        });
        this.describe("get", `${base}/organization`, { summary: "Whether the people of the company of the session may connect their own AI" });
        this.describe("put", `${base}/organization`, {
            summary: "Lets the people of the company connect their own AI, or not (off: no new token, and the ones they have stop until it is on again)",
            body: { type: "object", required: ["tokens_allowed"], properties: { tokens_allowed: { type: "boolean" } } },
            example: { tokens_allowed: false },
        });
    }
}

export default McpRoutes;
