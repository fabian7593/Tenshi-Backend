import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { ActionContext } from "@TenshiJS/generics/Controller/ActionController";
import { McpServer } from "@TenshiJS/entity/McpServer";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { idParam, pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { McpError } from "@TenshiJS/mcp/McpErrors";
import { McpServerAdminService } from "@TenshiJS/builtin/mcp/services/McpServerAdminService";
import { serverToResponse, syncToResponse } from "@TenshiJS/builtin/mcp/dtos/McpDTO";
import { readServerBody } from "@TenshiJS/builtin/mcp/validations/McpValidations";
import { MCP_RULES } from "@TenshiJS/builtin/mcp/utils/McpErrorRules";

/**
 * The allowlist of the external MCP servers (module mcp,; made with npm run tenshi generate
 * module McpServer, then adapted to actions: the rules are in McpServerAdminService). The permission
 * mcp.manage. The credentials of a server are never answered.
 */
export default class McpServerController extends ActionController {

    constructor(private readonly servers: McpServerAdminService = new McpServerAdminService()) {
        super(McpServer);
    }

    /** GET /mcp/servers?page=&size= */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.servers.list(page, size);
            return httpExec.successAction(rows.map(serverToResponse), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** POST /mcp/servers */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ httpExec }) => {
            const server = await this.servers.create(readServerBody(reqHandler.getRequest(), false), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(serverToResponse(server), ConstMessagesJson.MCP_SERVER_CREATED);
        });
    }

    /** GET /mcp/servers/:id */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.GET_BY_ID, async (id, { httpExec }) =>
            httpExec.successAction(serverToResponse(await this.servers.get(id)), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** PUT /mcp/servers/:id */
    async change(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.UPDATE, async (id, { httpExec }) => {
            const server = await this.servers.update(id, readServerBody(reqHandler.getRequest(), true), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(serverToResponse(server), ConstMessagesJson.MCP_SERVER_UPDATED);
        });
    }

    /** DELETE /mcp/servers/:id */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.DELETE, async (id, { httpExec }) => {
            const server = await this.servers.remove(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id: server.id, name: server.name }, ConstMessagesJson.MCP_SERVER_DELETED);
        });
    }

    /** POST /mcp/servers/:id/sync */
    async sync(reqHandler: RequestHandler): Promise<any> {
        return this.withId(reqHandler, ConstFunctions.UPDATE, async (id, { httpExec }) => {
            const { server, outcome } = await this.servers.sync(id, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(syncToResponse(server, outcome), ConstMessagesJson.MCP_SERVER_SYNCED);
        });
    }

    /** run() with the :id of the path (400 when it is not a positive number). */
    private withId(reqHandler: RequestHandler, action: string, work: (id: number, context: ActionContext) => Promise<unknown>) {
        return this.run(reqHandler, action, async (context) => {
            const id = idParam(reqHandler.getRequest());
            if (id === null) return context.httpExec.paramsError();
            return work(id, context);
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown): any {
        if (error instanceof McpError && error.code === "not_found") {
            return this.httpExec(reqHandler).dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.MCP_SERVER_NOT_FOUND);
        }
        const userId = reqHandler.getResponse().locals.jwtData?.id;
        return this.answerRules(reqHandler, error, MCP_RULES, userId === undefined ? null : String(userId));
    }
}
