/*
    CLI: serves the MCP server of the application over stdio (npm run mcp:stdio).
*/
//*************************************** */
//   npm run mcp:stdio      (node build/tenshi/cli/mcp.js)
//*************************************** */
// The MCP server of Tenshi over stdio, for development (; the logic is
// tenshi/mcp/server/McpStdioBridge.ts): an MCP client starts this program and every line it writes goes
// to POST /mcp of a Tenshi that is running. The MCP token comes from the environment (TENSHI_MCP_TOKEN),
// never from an argument; TENSHI_MCP_URL says where Tenshi is (default http://localhost:<SERVER.PORT>/mcp).
// Only the answers go to the standard output: the messages for a person go to the standard error.
import '../aliases';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { runStdioBridge } from '@TenshiJS/mcp/server/McpStdioBridge';

(async () => {
    const token = String(process.env.TENSHI_MCP_TOKEN ?? '').trim();
    if (token === '') {
        console.error('Set TENSHI_MCP_TOKEN (an MCP token of POST /mcp/tokens) in the environment of the MCP client.');
        process.exit(1);
    }
    const url = String(process.env.TENSHI_MCP_URL ?? '').trim() || `http://localhost:${ConfigManager.getInstance().getConfig().SERVER.PORT}/mcp`;
    console.error(`MCP over stdio: the messages go to ${url}`);
    await runStdioBridge({ url, token, input: process.stdin, output: process.stdout });
})().catch((error: any) => {
    console.error(`The MCP bridge stopped: ${String(error?.message ?? error)}`);
    process.exit(1);
});
