import { McpToken } from "@TenshiJS/entity/McpToken";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { tokenToResponse } from "@TenshiJS/builtin/mcp/dtos/McpDTO";

/*
    The MCP tokens of a user (module mcp): exported without their hash; deleted when the
    account is deleted (they stop working at once). The external servers an admin registered keep
    their row without the id of that admin.
*/
export const mcpPrivacyHandler: PrivacyHandler = {
    name: "mcp",

    async export({ userId, manager }) {
        const tokens = await manager.getRepository(McpToken).find({ where: { user_id: userId }, order: { id: "ASC" } });
        return { tokens: tokens.map(token => tokenToResponse(token)) };
    },

    async erase({ userId, manager }) {
        await manager.query("DELETE FROM mcp_tokens WHERE user_id = ?", [userId]);
        await manager.query("UPDATE mcp_servers SET user_id = NULL WHERE user_id = ?", [userId]);
    },
};
