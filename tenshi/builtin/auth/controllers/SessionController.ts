import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { ActionContext } from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { UserSession } from "@TenshiJS/entity/UserSession";
import { User } from "@TenshiJS/entity/User";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { pageOf, paginationOf, uuidParam } from "@TenshiJS/helpers/RequestParams";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { actorOf, assertCanManageLevel } from "@TenshiJS/rbac/RoleGuard";
import { closeSessionsSignedBefore } from "@TenshiJS/utils/nodeCacheUtils";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { loginReportToResponse, sessionToResponse } from "@TenshiJS/builtin/auth/dtos/UserSessionDTO";
import { loginReportFilters } from "@TenshiJS/builtin/auth/validations/SessionValidations";
import { ROLE_RULES } from "@TenshiJS/builtin/role/utils/RoleErrorRules";

/*
    The sessions of the users (see SessionRoutes.ts): each user sees and closes its own; an
    administrator (session.read / session.revoke) the ones of the users below its level; the login
    report (session.report) says when each user logs in.
*/
export default class SessionController extends ActionController {

    constructor(private readonly sessions: UserSessionService = new UserSessionService(),
                private readonly users: UserRepository = new UserRepository()) {
        super(UserSession);
    }

    /** GET /me/sessions?page=&size= (the session of the request is marked "current") */
    async mySessions(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.sessions.list(viewer.userId, page, size);
            return httpExec.successAction(rows.map(row => sessionToResponse(row, jwt.sid ?? null)), ConstHTTPRequest.GET_ALL_SUCCESS,
                paginationOf(total, page, size));
        });
    }

    /** DELETE /me/sessions/:id: closes one session of the user (its tokens stop at once) */
    async closeMySession(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const sessionId = uuidParam(reqHandler.getRequest());
            if (sessionId === null) return httpExec.paramsError();
            return this.revokeOne(reqHandler, httpExec, viewer.userId, sessionId, "revoked_by_user", viewer.userId);
        });
    }

    /** GET /users/:id/sessions?page=&size= */
    async userSessions(reqHandler: RequestHandler): Promise<any> {
        return this.withUser(reqHandler, false, async (user, { httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.sessions.list(String(user.id), page, size);
            return httpExec.successAction(rows.map(row => sessionToResponse(row)), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** DELETE /users/:id/sessions/:sessionId */
    async revokeUserSession(reqHandler: RequestHandler): Promise<any> {
        return this.withUser(reqHandler, true, async (user, { viewer, httpExec }) => {
            const sessionId = uuidParam(reqHandler.getRequest(), "sessionId");
            if (sessionId === null) return httpExec.paramsError();
            return this.revokeOne(reqHandler, httpExec, String(user.id), sessionId, "revoked_by_admin", viewer.userId);
        });
    }

    /** DELETE /users/:id/sessions: closes every session of the user */
    async revokeAllUserSessions(reqHandler: RequestHandler): Promise<any> {
        return this.withUser(reqHandler, true, async (user, { viewer, httpExec }) => {
            const userId = String(user.id);
            const ended = await this.sessions.endAll(userId, "revoked_by_admin", viewer.userId);
            // The tokens without a session (signed before 2.0) stop too
            await closeSessionsSignedBefore(userId, Math.floor(Date.now() / 1000));
            await eventBus.publish("session.revoked", { userId, sessionId: null, reason: "revoked_by_admin", context: eventContextOf(reqHandler.getResponse()) });
            return httpExec.successAction({ user_id: userId, sessions: ended.length }, ConstMessagesJson.SESSIONS_REVOKED);
        });
    }

    /** GET /reports/logins?from=&to=&user_id=&organization_id=&page=&size= */
    async loginReport(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const filters = loginReportFilters(reqHandler.getRequest());
            if (filters === null) {
                return httpExec.validationError(ConstMessagesJson.LOGIN_REPORT_RANGE);
            }
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.sessions.report(filters.from, filters.to, filters.userId, page, size, filters.organizationId ?? null);
            return httpExec.successAction(rows.map(loginReportToResponse), ConstMessagesJson.LOGIN_REPORT, paginationOf(total, page, size));
        });
    }

    /** Ends one session of [userId] (404 when it is not a session of that user). */
    private async revokeOne(reqHandler: RequestHandler, httpExec: any, userId: string, sessionId: string,
                            reason: "revoked_by_user" | "revoked_by_admin", endedBy: string): Promise<any> {
        if ((await this.sessions.get(userId, sessionId)) === null) {
            return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.SESSION_NOT_FOUND);
        }
        await this.sessions.end(sessionId, reason, endedBy);
        await eventBus.publish("session.revoked", { userId, sessionId, reason, context: eventContextOf(reqHandler.getResponse()) });
        return httpExec.successAction({ id: sessionId }, ConstMessagesJson.SESSION_REVOKED);
    }

    /**
     * run() with the user of /users/:id. [manage] = the actor changes something of that user: its
     * role must be below the level of the actor (the super admin manages everybody; a user, itself).
     */
    private withUser(reqHandler: RequestHandler, manage: boolean, work: (user: User, context: ActionContext) => Promise<unknown>) {
        return this.run(reqHandler, null, async (context) => {
            const id = uuidParam(reqHandler.getRequest());
            if (id === null) return context.httpExec.paramsError();
            const user: User | null = await this.users.findById(id, true);
            if (!user) return context.httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
            if (manage && String(user.id) !== context.viewer.userId) {
                assertCanManageLevel(await actorOf(context.jwt), await getPermissionService().levelOf(user.role_code), "user");
            }
            return work(user, context);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ROLE_RULES);
    }
}
