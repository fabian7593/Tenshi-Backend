import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { McpError } from "@TenshiJS/mcp/McpErrors";

/*
    The statuses of the errors of the routes of the module mcp: an McpError gets its
    status and its message (written for the client: it says what to fix).
*/
export const MCP_RULES: RuleTable = {
    errorClass: McpError,
    codes: {
        invalid: ConstStatusJson.VALIDATIONS,
        not_found: ConstStatusJson.NOT_FOUND,
        conflict: ConstStatusJson.CONFLICT,
        not_configured: { status: ConstStatusJson.SERVICE_UNAVAILABLE, key: ConstMessagesJson.MCP_NOT_CONFIGURED },
        not_allowed: ConstStatusJson.FORBIDDEN,
        tool_not_allowed: ConstStatusJson.FORBIDDEN,
        organization_off: ConstStatusJson.FORBIDDEN,
        remote_error: ConstStatusJson.BAD_GATEWAY,
        unreachable: ConstStatusJson.BAD_GATEWAY,
    },
    otherwise: ConstStatusJson.BAD_GATEWAY,
};