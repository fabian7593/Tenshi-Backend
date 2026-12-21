import { NextFunction, Request, Response } from "express";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { RequestHandler } from "@TenshiJS/modules/index";
import { McpToken } from "@TenshiJS/entity/McpToken";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { readCorsSettings } from "@TenshiJS/middlewares/CorsHandlerMiddleware";
import { errorReferenceText, maskSecretsForLog, newErrorReference } from "@TenshiJS/utils/httpUtils";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { JSON_RPC_ERRORS, MCP_PROTOCOL_HEADER, MCP_PROTOCOL_VERSIONS, rpcError } from "@TenshiJS/mcp/McpProtocol";
import { authenticateMcpToken, McpAuthFailure } from "@TenshiJS/mcp/server/McpTokens";
import { McpCaller, McpEndpoint } from "@TenshiJS/mcp/server/McpEndpoint";

/** What a client reads when its token is refused (the same for every reason but the permission: never say which part failed). */
const AUTH_MESSAGES: Record<McpAuthFailure, string> = {
    missing: "Send an MCP token: Authorization: Bearer tmcp_... (POST /mcp/tokens creates one)",
    unknown: "The MCP token is not valid",
    revoked: "The MCP token is not valid",
    expired: "The MCP token is not valid",
    user_inactive: "The MCP token is not valid",
    no_permission: "Your role cannot connect MCP clients (it needs the permission mcp.connect)",
    organization_off: "Your company does not let its people connect their own AI now (its owner or an admin can turn it on)",
};

/** The refusals that say what is missing (403); every other one is only "not valid" (401). */
const FORBIDDEN_REASONS: ReadonlyArray<McpAuthFailure> = ["no_permission", "organization_off"];

/** The id of the message of a request (to answer an error to it), or null. */
function idOf(body: unknown): string | number | null {
    const id = (body as any)?.id;
    return typeof id === "string" || typeof id === "number" ? id : null;
}

/*
    The endpoint of the MCP server of Tenshi (module mcp): POST /mcp, the Streamable HTTP
    transport of the Model Context Protocol. It is a protocol route: public for the security middleware
    (MCP_ROUTES_WITHOUT_JWT), because an MCP client sends its MCP token, not a JWT nor the API key; the
    first step checks that token (and the origin of a browser), the second the limit of the user, the
    third answers the JSON-RPC message (tenshi/mcp/server/McpEndpoint.ts). No step builds a
    RequestHandler: the routes are marked with noProbe() for the OpenAPI generator.
*/
export default class McpProtocolController extends ActionController {

    constructor() {
        super(McpToken);
    }

    /** First step: the origin of a browser must be an allowed one (DNS rebinding), and the MCP token must work. */
    async authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
        try {
            const origin = typeof req.headers.origin === "string" ? req.headers.origin.trim().replace(/\/+$/, "") : "";
            if (origin !== "" && !readCorsSettings().allowedOrigins.includes(origin)) {
                res.status(403).json(rpcError(idOf(req.body), JSON_RPC_ERRORS.FORBIDDEN, "The origin of the request is not allowed (SERVER.CORS.ALLOWED_ORIGINS)"));
                return;
            }
            const result = await authenticateMcpToken(req.headers.authorization);
            if (!result.ok) {
                if (result.reason !== "missing") {
                    await recordAudit({
                        action: "mcp.auth_failed", entity: "mcp_token", entityId: result.tokenPrefix, security: true,
                        context: eventContextOf(res), changes: { reason: result.reason, token_prefix: result.tokenPrefix },
                    });
                }
                res.setHeader("WWW-Authenticate", 'Bearer realm="mcp"');
                const forbidden = FORBIDDEN_REASONS.includes(result.reason);
                const status = forbidden ? 403 : 401;
                const code = forbidden ? JSON_RPC_ERRORS.FORBIDDEN : JSON_RPC_ERRORS.UNAUTHORIZED;
                res.status(status).json(rpcError(idOf(req.body), code, AUTH_MESSAGES[result.reason]));
                return;
            }
            // The rest of the request (the limit per user, the audit) knows the user of the token
            res.locals.jwtData = result.identity;
            const caller: McpCaller = { tokenId: result.token.id, identity: result.identity, scope: result.scope, context: eventContextOf(res) };
            res.locals.mcpCaller = caller;
            next();
        } catch (error) {
            await this.internalError(req, res, error);
        }
    }

    /** Third step: the answer of the JSON-RPC message (202 without a body for a notification). */
    async message(req: Request, res: Response): Promise<void> {
        try {
            // A client that says it speaks a revision this server does not know is told so (Streamable HTTP)
            const version = req.headers[MCP_PROTOCOL_HEADER];
            if (typeof version === "string" && version !== "" && !MCP_PROTOCOL_VERSIONS.includes(version)) {
                res.status(400).json(rpcError(idOf(req.body), JSON_RPC_ERRORS.INVALID_REQUEST,
                    `Unsupported MCP-Protocol-Version: ${version.slice(0, 30)} (this server speaks ${MCP_PROTOCOL_VERSIONS.join(", ")})`));
                return;
            }
            const answer = await new McpEndpoint(req.app).handle(req.body, res.locals.mcpCaller as McpCaller);
            if (answer === null) {
                res.status(202).end();
                return;
            }
            res.status(200).json(answer);
        } catch (error) {
            await this.internalError(req, res, error);
        }
    }

    /** GET and DELETE /mcp: this server keeps no stream and no session (every request carries its token). */
    notAllowed(req: Request, res: Response): void {
        res.setHeader("Allow", "POST");
        res.status(405).json(rpcError(null, JSON_RPC_ERRORS.METHOD_NOT_FOUND, "Send the messages with POST /mcp: this server keeps no stream and no session"));
    }

    /** An error of Tenshi: the details go to the log with a reference, the client gets the reference. */
    private async internalError(req: Request, res: Response, error: unknown): Promise<void> {
        const reference = newErrorReference();
        await insertLogBackend("mcp", this.getControllerName(), `[ref ${reference}] ${maskSecretsForLog(String((error as any)?.message ?? error))}`,
            500, "ERROR", null, null);
        if (!res.headersSent) {
            res.status(500).json(rpcError(idOf(req.body), JSON_RPC_ERRORS.INTERNAL_ERROR, `The request failed. ${errorReferenceText(reference)}`));
        }
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.httpExec(reqHandler).generalError(error, reqHandler.getMethod(), this.getControllerName());
    }
}
