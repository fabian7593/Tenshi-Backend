/*
    The errors of the MCP layer of Tenshi. The routes of the module mcp turn each code into
    an HTTP status; the tool loop gives the message to the model when an external tool fails.
*/

import { RuleError } from "@TenshiJS/errors/RuleError";

export type McpErrorCode =
    /** The external server is not in the allowlist, or it is not active (Tenshi never connects to it) */
    | "not_allowed"
    /** The tool is not one of the allowed tools of its server */
    | "tool_not_allowed"
    /** The server or the tool answered that it failed, or its answer is not MCP */
    | "remote_error"
    /** The server could not be reached in time (or its address is refused) */
    | "unreachable"
    /** A body or a value is wrong (the message says what to fix) */
    | "invalid"
    | "not_found"
    | "conflict"
    /** MCP.ENCRYPTION_KEY is missing and a server needs credentials */
    | "not_configured"
    /** Phase 4: the company of the session does not let its people connect their own AI */
    | "organization_off";

export class McpError extends RuleError<McpErrorCode> {}
