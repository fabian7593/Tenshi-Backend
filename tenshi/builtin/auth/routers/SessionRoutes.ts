import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import SessionController from "@TenshiJS/builtin/auth/controllers/SessionController";

/** The permissions of the session routes (declared by the module auth, tenshi/builtin/auth/AuthModule.ts). */
export const SESSION_PERMISSIONS = Object.freeze({
    READ: "session.read",
    REVOKE: "session.revoke",
    REPORT: "session.report",
});

/**
 * The sessions of the users (table user_sessions):
 *
 *   GET    /me/sessions                          the sessions of the user ("current" marks this one)   (any JWT)
 *   DELETE /me/sessions/:id                      close one of them (its tokens stop at once)            (any JWT)
 *   GET    /users/:id/sessions                   the sessions of a user                                 (session.read)
 *   DELETE /users/:id/sessions/:sessionId        close one session of a user below the own level        (session.revoke)
 *   DELETE /users/:id/sessions                   close every session of a user below the own level      (session.revoke)
 *   GET    /reports/logins?from=&to=&user_id=    logins by user and day (first, last, how many, time)   (session.report)
 */
class SessionRoutes extends GenericRoutes {
    constructor() {
        super(new SessionController(), "/me/sessions");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as SessionController;

        this.router.get(`${this.getRouterName()}`, (req: Request, res: Response) => controller().mySessions(this.handler(req, res, "mySessions")));
        this.router.delete(`${this.getRouterName()}/:id`, (req: Request, res: Response) =>
            controller().closeMySession(this.handler(req, res, "closeMySession")));
        this.router.get(`/users/:id/sessions`, (req: Request, res: Response) =>
            controller().userSessions(this.handler(req, res, "userSessions", SESSION_PERMISSIONS.READ)));
        this.router.delete(`/users/:id/sessions/:sessionId`, (req: Request, res: Response) =>
            controller().revokeUserSession(this.handler(req, res, "revokeUserSession", SESSION_PERMISSIONS.REVOKE)));
        this.router.delete(`/users/:id/sessions`, (req: Request, res: Response) =>
            controller().revokeAllUserSessions(this.handler(req, res, "revokeAllUserSessions", SESSION_PERMISSIONS.REVOKE)));
        this.router.get(`/reports/logins`, (req: Request, res: Response) =>
            controller().loginReport(this.handler(req, res, "loginReport", SESSION_PERMISSIONS.REPORT)));

        this.describe("get", this.getRouterName(), { summary: "My sessions, the newest first (current marks the one of this request)", paged: true });
        this.describe("get", `/users/:id/sessions`, { summary: "The sessions of a user, the newest first (session.read)", paged: true });
        this.describe("get", `/reports/logins`, { summary: "The logins by user and day: first, last, how many and the time connected (session.report)", paged: true,
            query: { from: { type: "string", description: "Start of the range (ISO 8601)" }, to: { type: "string", description: "End of the range (ISO 8601)" },
                     user_id: { type: "string", description: "Only this user" }, organization_id: { type: "string", description: "Multi-tenant mode: only the sessions of this company" } } });
    }
}

export default SessionRoutes;
