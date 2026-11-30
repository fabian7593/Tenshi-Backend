/*
    The Model Context Protocol in Tenshi (module mcp).

      Server   the tools are the routes the modules declare in defineModule (mcpTools), with the input
               of openapi.json; an MCP client sends an MCP token (tenshi/mcp/server).
      Client   the external servers of the allowlist (table mcp_servers) and their allowed tools, for
               the tool loop and the agents (tenshi/mcp/client):

                   const tools = await externalMcpTools(["docs"]);   // AITool[] "docs__search"...
*/
export { McpError, McpErrorCode } from "tenshi/mcp/McpErrors";
export { MCP_PROTOCOL_VERSIONS, LATEST_MCP_PROTOCOL_VERSION } from "tenshi/mcp/McpProtocol";
export { MCP_CONNECT_PERMISSION, MCP_TOKEN_PREFIX } from "tenshi/mcp/server/McpTokens";
export { catalogTools, toolsFor, promptsFor } from "tenshi/mcp/server/McpCatalog";
export {
    MCP_TOOLS_PERMISSION, MCP_TOOL_SEPARATOR, callExternalTool, externalMcpTools, findAllowedServer,
} from "tenshi/mcp/client/McpServerDirectory";
