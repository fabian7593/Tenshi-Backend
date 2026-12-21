import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { McpServer } from "@TenshiJS/entity/McpServer";
import { McpToken } from "@TenshiJS/entity/McpToken";
import { McpOrganizationSetting } from "@TenshiJS/entity/McpOrganizationSetting";
import { MCP_ORGANIZATION_PERMISSION } from "@TenshiJS/mcp/server/McpOrganizationAccess";
import { MCP_AUDITED_ACTIONS } from "@TenshiJS/mcp/server/McpEndpoint";
import { MCP_CONNECT_PERMISSION } from "@TenshiJS/mcp/server/McpTokens";
import { MCP_TOOLS_PERMISSION } from "@TenshiJS/mcp/client/McpServerDirectory";
import McpRoutes from "@TenshiJS/builtin/mcp/routers/McpRoutes";
import McpServerRoutes, { MCP_MANAGE_PERMISSION } from "@TenshiJS/builtin/mcp/routers/McpServerRoutes";
import { mcpPrivacyHandler } from "@TenshiJS/builtin/mcp/privacy/McpPrivacy";

/**
 * Module mcp (; made with npm run tenshi generate module McpServer, then adapted): the Model
 * Context Protocol, off by default.
 *
 *  - Tenshi as an MCP server (POST /mcp): the tools are the routes the modules declare in mcpTools of
 *    defineModule (nothing else is offered), and the prompts the ones of mcpPrompts. An MCP client sends
 *    an MCP token of its user (POST /mcp/tokens, with a scope of tools); every call runs its route with
 *    the identity of the token (permission, tenant, credits, validations, rate limit) and is audited.
 *  - Tenshi as an MCP client: the allowlist of external servers (/mcp/servers, the admin), with encrypted
 *    credentials, the allowed tools of each one and their approval; externalMcpTools() gives them to the
 *    tool loop and the agents (guardrails of F2b, pauses of F1). Tenshi never connects to another server.
 *
 * Phase 4: a company may turn off the tokens of its people (mcp_organization_settings, the permission
 * mcp.organization of its owner and admins).
 *
 * Off: POST /mcp and the routes answer 404, no external server is called; the tokens and servers stay.
 */
export const mcpModule = defineModule({
    name: "mcp",
    version: "2.0.0",
    description: "The Model Context Protocol: Tenshi as an MCP server of the tools the modules declare, and as an MCP client of an allowlist",
    routes: () => [new McpRoutes(), new McpServerRoutes()],
    disabledMessage: ConstMessagesJson.MCP_DISABLED,
    entities: [McpServer, McpToken, McpOrganizationSetting],
    migrations: [coreModuleMigrationsDir("mcp")],
    privacy: [mcpPrivacyHandler],
    permissions: [
        { key: MCP_CONNECT_PERMISSION, description: "Connect MCP clients to Tenshi: create MCP tokens and use the tools the role allows", grantTo: ["admin", "client"] },
        { key: MCP_TOOLS_PERMISSION, description: "Let the AI runs of the user call the tools of the external MCP servers of the allowlist", grantTo: ["admin"] },
        { key: MCP_MANAGE_PERMISSION, description: "Manage the allowlist of the external MCP servers (URL, credentials, allowed tools)", grantTo: ["admin"] },
        {
            key: MCP_ORGANIZATION_PERMISSION, scope: "organization", grantTo: ["admin", "owner"],
            description: "Decide whether the people of the active organization may connect their own AI (MCP tokens)",
        },
    ],
    auditedActions: [...MCP_AUDITED_ACTIONS],
});
