import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import McpServerController from "@TenshiJS/builtin/mcp/controllers/McpServerController";

/** The permission of the allowlist of the external MCP servers (the admin gets it). */
export const MCP_MANAGE_PERMISSION = "mcp.manage";

/**
 * Tenshi as an MCP client: the allowlist of the external MCP servers (module mcp,; made with
 * npm run tenshi generate module McpServer, then adapted: no generic CRUD nor bulk routes). Tenshi only
 * connects to the active servers of this list, and only calls the tools each one allows. The
 * permission mcp.manage; every change is audited; the credentials are never answered.
 *
 *   GET    /mcp/servers             ?page=&size=
 *   POST   /mcp/servers             { name, url, description?, auth_type?, auth_header?, credentials?, tools?, timeout_ms?, is_active? }
 *   GET    /mcp/servers/:id
 *   PUT    /mcp/servers/:id         the same fields but name (credentials: a new secret, or null to remove it)
 *   DELETE /mcp/servers/:id         out of the allowlist (the row stays)
 *   POST   /mcp/servers/:id/sync    reads its tools and keeps the checked definitions of the allowed ones
 *
 * Phase 4: a server may start without tools; its sync keeps every tool it offers (offered), and the admin then
 * chooses the allowed ones with PUT (tools) and syncs again so they reach the agents.
 */
class McpServerRoutes extends GenericRoutes {

    constructor() {
        super(new McpServerController(), "/mcp/servers");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(MCP_MANAGE_PERMISSION).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as McpServerController;

        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "getMcpServers")));
        this.router.post(base, (req: Request, res: Response) => controller().create(this.handler(req, res, "insertMcpServer")));
        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getMcpServer")));
        this.router.put(`${base}/:id`, (req: Request, res: Response) => controller().change(this.handler(req, res, "updateMcpServer")));
        this.router.delete(`${base}/:id`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deleteMcpServer")));
        this.router.post(`${base}/:id/sync`, (req: Request, res: Response) => controller().sync(this.handler(req, res, "syncMcpServer")));

        const tools = {
            type: "array", minItems: 0, maxItems: 100, description: "The tools Tenshi may call (approval: a person approves every call first; true unless it says false)",
            items: { type: "object", required: ["name"], properties: { name: { type: "string" }, approval: { type: "boolean" } } },
        };
        const fields = {
            url: { type: "string", description: "The Streamable HTTP endpoint of the server (https in production)" },
            description: { type: "string" },
            auth_type: { type: "string", enum: ["none", "bearer", "header"] },
            auth_header: { type: "string", description: "The header of the secret for auth_type header (\"X-Api-Key\")" },
            credentials: { type: ["string", "null"], description: "The secret: kept encrypted and never answered" },
            tools,
            timeout_ms: { type: "integer", minimum: 100, description: "The most one call may take (MCP.CLIENT.TIMEOUT_MS at most)" },
            is_active: { type: "boolean" },
        };
        this.describe("get", base, { summary: "The external MCP servers of the allowlist", paged: true });
        this.describe("post", base, {
            summary: "Adds an external MCP server to the allowlist (sync it to offer its tools)",
            body: { type: "object", required: ["name", "url"], properties: {
                name: { type: "string", description: "Lowercase letters, digits and _ (at most 20): the start of the names of its tools" }, ...fields,
            } },
            example: { name: "docs", url: "https://mcp.example.com/mcp", auth_type: "bearer", credentials: "{{mcp_server_secret}}",
                tools: [{ name: "search", approval: false }, { name: "create_page", approval: true }] },
        });
        this.describe("get", `${base}/:id`, { summary: "An external MCP server (never its credentials)" });
        this.describe("put", `${base}/:id`, {
            summary: "Changes an external MCP server (its name never changes; a new URL forgets the definitions of its tools)",
            body: { type: "object", properties: fields },
            example: { tools: [{ name: "search" }], is_active: true },
        });
        this.describe("delete", `${base}/:id`, { summary: "Takes an external MCP server out of the allowlist: Tenshi stops calling it at once" });
        this.describe("post", `${base}/:id/sync`, {
            noBody: true,
            summary: "Reads the tools of the server and keeps the checked definitions of the allowed ones",
            description: "A tool whose description has instructions for the model is refused. The answer lists every tool of the server, " +
                "and the server keeps that list (offered) to choose its allowed tools.",
        });
    }
}

export default McpServerRoutes;
