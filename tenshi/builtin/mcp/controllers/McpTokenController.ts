import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { McpToken } from "@TenshiJS/entity/McpToken";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { idParam } from "@TenshiJS/helpers/RequestParams";
import { McpError } from "@TenshiJS/mcp/McpErrors";
import { promptsFor, toolDescriptor, toolsFor } from "@TenshiJS/mcp/server/McpCatalog";
import { McpTokenAdminService } from "@TenshiJS/builtin/mcp/services/McpTokenAdminService";
import { tokenToResponse } from "@TenshiJS/builtin/mcp/dtos/McpDTO";
import { readTokenBody } from "@TenshiJS/builtin/mcp/validations/McpValidations";
import { MCP_RULES } from "@TenshiJS/builtin/mcp/utils/McpErrorRules";

/**
 * The routes of a user who connects MCP clients to Tenshi (module mcp,; the permission
 * mcp.connect): the tools and prompts its role may use, and its MCP tokens.
 */
export default class McpTokenController extends ActionController {

    constructor(private readonly tokens: McpTokenAdminService = new McpTokenAdminService()) {
        super(McpToken);
    }

    /** GET /mcp/tools: what an MCP client of this user sees (tools/list and prompts/list) */
    async tools(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ jwt, httpExec }) => {
            const tools = (await toolsFor(jwt, null)).map(tool => ({ ...toolDescriptor(tool), operation: tool.operation, permission: tool.permission }));
            const prompts = (await promptsFor(jwt)).map(prompt => ({ name: prompt.key, description: prompt.description, permission: prompt.permission }));
            return httpExec.successAction({ tools, prompts }, ConstMessagesJson.MCP_TOOLS);
        });
    }

    /** GET /mcp/tokens */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ viewer, httpExec }) =>
            httpExec.successAction((await this.tokens.list(viewer.userId)).map(token => tokenToResponse(token)), ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** POST /mcp/tokens { name, tools?, expires_in_days? } -> the token, shown once */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ jwt, httpExec }) => {
            const { token, secret } = await this.tokens.create(jwt, readTokenBody(reqHandler.getRequest()), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ ...tokenToResponse(token), token: secret }, ConstMessagesJson.MCP_TOKEN_CREATED);
        });
    }

    /** DELETE /mcp/tokens/:id */
    async revoke(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const token = await this.tokens.revoke(viewer.userId, id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(tokenToResponse(token), ConstMessagesJson.MCP_TOKEN_REVOKED);
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown): any {
        if (error instanceof McpError && error.code === "not_found") {
            return this.httpExec(reqHandler).dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.MCP_TOKEN_NOT_FOUND);
        }
        const userId = reqHandler.getResponse().locals.jwtData?.id;
        return this.answerRules(reqHandler, error, MCP_RULES, userId === undefined ? null : String(userId));
    }
}
