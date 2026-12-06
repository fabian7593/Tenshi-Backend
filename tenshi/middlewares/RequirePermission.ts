import { Request, Response, NextFunction, RequestHandler as ExpressHandler } from "express";
import HttpAction from "tenshi/helpers/HttpAction";
import JWTObject from "tenshi/objects/JWTObject";
import { ConstMessagesJson } from "tenshi/consts/Const";
import { getPermissionService } from "tenshi/rbac/PermissionService";
import { PERMISSION_TAG } from "tenshi/openapi/RouteRegistry";
import { answerSupportNotAllowed, supportDenies } from "tenshi/tenancy/PlatformGuard";

/*
    requirePermission("x.y"): an Express middleware for a route that needs a permission (the roles
    of the database, see tenshi/rbac). It goes after StartMiddleware (which reads the JWT):

        this.router.get("/reports/sales", requirePermission("report.sales"), handler);
        // or, in a class of GenericRoutes:
        this.router.get("/reports/sales", this.requirePermission("report.sales"), handler);

      - no JWT (or a JWT without role)  -> 401
      - the role does not have it         -> 403
      - otherwise next(); res.locals.permissionScopes["x.y"] says "own" or "all"

    Routes built with RequestHandlerBuilder can use .requirePermission("x.y") instead: the generic
    controllers check it with the rest of the validations (and apply the scope "own" to the rows).
*/

/** The scope the role of the request got for [permission] ("own" | "all"), or null when it was not checked. */
export function permissionScopeOf(res: Response, permission: string): "own" | "all" | null {
    return res.locals?.permissionScopes?.[permission] ?? null;
}

export function requirePermission(permission: string): ExpressHandler {
    const middleware: ExpressHandler = async (req: Request, res: Response, next: NextFunction) => {
        const httpExec: HttpAction = res.locals.httpExec ?? new HttpAction(res);
        const jwt: JWTObject | null = res.locals.jwtData ?? null;
        if (!jwt || typeof jwt.role !== "string" || jwt.role === "") {
            return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
        }
        try {
            const decision = await getPermissionService().check(jwt.role, permission, typeof jwt.org === "string" ? jwt.org : null);
            if (!decision.allowed) {
                return httpExec.forbiddenError(ConstMessagesJson.ROLE_AUTH_ERROR);
            }
            if (supportDenies(jwt, permission)) {
                return answerSupportNotAllowed(httpExec);
            }
            res.locals.permissionScopes = { ...(res.locals.permissionScopes ?? {}), [permission]: decision.scope };
            next();
        } catch (error) {
            next(error);
        }
    };
    // The OpenAPI generator reads the permission of a route from its middlewares (tenshi/openapi)
    (middleware as any)[PERMISSION_TAG] = permission;
    return middleware;
}
