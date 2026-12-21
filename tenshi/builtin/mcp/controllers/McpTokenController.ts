import { RequestHandler } from "@TenshiJS/modules/index";
import { config } from "@TenshiJS/index";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { McpTokenRepository } from "@TenshiJS/mcp/server/McpTokens";
import { setTokensAllowed, tokensAllowedIn } from "@TenshiJS/mcp/server/McpOrganizationAccess";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { McpToken } from "@TenshiJS/entity/McpToken";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { idParam } from "@TenshiJS/helpers/RequestParams";
import { McpError } from "@TenshiJS/mcp/McpErrors";
import { promptsFor, toolDescriptor, toolsFor } from "@TenshiJS/mcp/server/McpCatalog";
import { McpTokenAdminService } from "@TenshiJS/builtin/mcp/services/McpTokenAdminService";
import { tokenToResponse } from "@TenshiJS/builtin/mcp/dtos/McpDTO";
import { readOrganizationBody, readTokenBody } from "@TenshiJS/builtin/mcp/validations/McpValidations";
import { MCP_RULES } from "@TenshiJS/builtin/mcp/utils/McpErrorRules";

/** Multi-tenant: the company of the session (null: none, or a SaaS without companies). */
function companyOf(jwt: JWTObject): string | null {
    return isMultiTenant() && typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
}

/**
 * The routes of a user who connects MCP clients to Tenshi (module mcp,; the permission
 * mcp.connect): the tools and prompts its role may use, and its MCP tokens. Phase 4: what the screen "Connect your
 * AI" needs (GET /mcp/connect), the tokens of the company of the session, and the switch of a company
 * (GET and PUT /mcp/organization, the permission mcp.organization).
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

    /**
     * GET /mcp/connect: what "Connect your AI" shows besides the tokens: the address MCP clients use (null: the web
     * shows the one of the API it knows), the most days and tokens, how many of the person's tokens work now (in every
     * company: the limit counts them all), and whether the company of the session lets its people connect their AI.
     */
    async connect(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ jwt, viewer, httpExec }) => {
            const settings = config.MCP.SERVER;
            const organizationId = companyOf(jwt);
            const [inUse, allowed] = await withTransaction(async (manager) => [
                await new McpTokenRepository(manager).countUsable(viewer.userId, new Date()),
                organizationId === null ? null : await tokensAllowedIn(organizationId, manager),
            ] as const);
            return httpExec.successAction({
                server_url: settings.PUBLIC_URL === "" ? null : settings.PUBLIC_URL,
                token_days: settings.TOKEN_DAYS,
                max_tokens: settings.MAX_TOKENS_PER_USER,
                tokens_in_use: inUse,
                organization: allowed === null ? null : { tokens_allowed: allowed },
            }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** GET /mcp/tokens (multi-tenant: the ones of the company of the session) */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ jwt, viewer, httpExec }) =>
            httpExec.successAction((await this.tokens.list(viewer.userId, companyOf(jwt))).map(token => tokenToResponse(token)), ConstHTTPRequest.GET_ALL_SUCCESS));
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
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ jwt, viewer, httpExec }) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return httpExec.paramsError();
            const token = await this.tokens.revoke(viewer.userId, id, eventContextOf(reqHandler.getResponse()), companyOf(jwt));
            return httpExec.successAction(tokenToResponse(token), ConstMessagesJson.MCP_TOKEN_REVOKED);
        });
    }

    /** GET /mcp/organization: whether the people of the company of the session may connect their own AI. */
    async organization(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_BY_ID, async ({ jwt, httpExec }) => {
            const organizationId = companyOf(jwt);
            if (organizationId === null) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.ROUTE_DONT_EXISTS);
            return httpExec.successAction({ tokens_allowed: await tokensAllowedIn(organizationId) }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** PUT /mcp/organization { tokens_allowed }: its owner or an admin decides it (off: its tokens stop at once). */
    async setOrganization(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ jwt, httpExec }) => {
            const organizationId = companyOf(jwt);
            if (organizationId === null) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.ROUTE_DONT_EXISTS);
            const { tokensAllowed } = readOrganizationBody(reqHandler.getRequest());
            const saved = await setTokensAllowed(organizationId, tokensAllowed, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ tokens_allowed: saved }, ConstHTTPRequest.UPDATE_SUCCESS);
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
