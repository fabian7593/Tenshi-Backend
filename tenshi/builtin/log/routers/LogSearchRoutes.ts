import { Request, Response, RequestHandlerBuilder, GenericRoutes, RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { Log } from "@TenshiJS/entity/Log";
import { pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { LogSearchError, LogSearchService, readLogDate, readLogLevel } from "@TenshiJS/builtin/log/services/LogSearchService";

/** Who reads the logs: the people of the platform (the admin of a company never holds it). */
export const LOG_READ_PERMISSION = "log.get_all";

const LOG_SEARCH_RULES: RuleTable = {
    errorClass: LogSearchError,
    codes: {
        invalid_date: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.INVALID_QUERY_PARAMS, reason: "invalid_date" },
        invalid_level: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.INVALID_QUERY_PARAMS, reason: "invalid_level" },
    },
    otherwise: ConstStatusJson.VALIDATIONS,
};

/** ?starts=: beginnings of messages, one per line; at most the ones the screen of the logs has words for. */
const MAX_STARTS = 100;
function startsQuery(value: unknown): string[] {
    const text = textQuery(value, 10_000);
    return text === null ? [] : text.split("\n").map(line => line.trim()).filter(line => line !== "").slice(0, MAX_STARTS);
}

/** GET /logs (see LogSearchService.ts). */
class LogSearchController extends ActionController {
    constructor(private readonly logs: LogSearchService = new LogSearchService()) {
        super(Log);
    }

    async search(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const query = reqHandler.getRequest().query;
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.logs.search({
                from: readLogDate(query.from, false),
                to: readLogDate(query.to, true),
                level: readLogLevel(query.level),
                text: textQuery(query.q, 200),
                starts: startsQuery(query.starts),
                person: textQuery(query.person, 200),
                routine: query.routine === "true" || query.routine === "1",
            }, page, size);
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, LOG_SEARCH_RULES);
    }
}

/**
 * Phase 4, step 7: the Logs screen of the super admin.
 *
 *   GET /logs?from=&to=&level=&q=&starts=&person=&routine=&page=&size=     the logs, the newest first (log.get_all)
 */
class LogSearchRoutes extends GenericRoutes {
    constructor() {
        super(new LogSearchController(), "/logs");
    }

    protected initializeRoutes() {
        this.router.get(this.getRouterName(), (req: Request, res: Response) =>
            (this.getController() as LogSearchController).search(
                new RequestHandlerBuilder(res, req).setMethod("searchLogs").requirePermission(LOG_READ_PERMISSION).build()));

        this.describe("get", this.getRouterName(), {
            summary: "Search the logs (for the Logs screen of the super admin)",
            paged: true,
            description: "The newest first, paginated like every list. from and to: a day (2026-12-20, the whole day) or a moment (ISO 8601). level: error " +
                "(the type ERROR or a status of 500 or more), warning (a refusal: a status from 400 to 499 or the type WARN) or info (the rest). q: a text in the " +
                "message, the method, the class or the action. starts (with q): beginnings of messages that count as found too, one per line, for a screen that says " +
                "some messages in its own words. person: an email or a name (or a part of them) or a user id. routine: true brings also the automatic " +
                "tasks that ended well (they run every minute; the ones that failed are always there). Each row has the person it was about (name and " +
                "email) and its technical details apart. 400 data { reason: \"invalid_date\" | \"invalid_level\" }.",
            response: {
                type: "array", items: {
                    type: "object", properties: {
                        id: { type: "integer" }, created_date: { type: "string", format: "date-time" },
                        level: { type: "string", enum: ["error", "warning", "info"] }, message: { type: "string" },
                        person: { type: ["object", "null"], properties: { id: { type: "string" }, name: { type: "string" }, email: { type: "string" } } },
                        details: {
                            type: "object", properties: {
                                method: { type: ["string", "null"] }, class: { type: ["string", "null"] }, action: { type: ["string", "null"] },
                                type: { type: ["string", "null"] }, status: { type: ["integer", "null"] }, ip_address: { type: ["string", "null"] },
                                environment: { type: ["string", "null"] }, platform: { type: ["string", "null"] }, device: { type: ["string", "null"] },
                                data: { type: ["string", "null"] }, user_id: { type: ["string", "null"] },
                            },
                        },
                    },
                },
            },
            responseExample: [{
                id: 812, created_date: "2026-12-20T15:00:00.000Z", level: "warning", message: "Incorrect Password Login",
                person: { id: "6f1c2b9e-1b7a-4c47-9a53-3f1c9d1e2a10", name: "A waiter", email: "waiter@example.com" },
                details: { method: "login", class: null, action: "LoginTracking", type: "UNAUTHORIZED", status: 401, ip_address: "203.0.113.7", environment: "web", platform: "Windows", device: null, data: null, user_id: "6f1c2b9e-1b7a-4c47-9a53-3f1c9d1e2a10" },
            }],
        });
    }
}

export default LogSearchRoutes;
