import { Request } from "express";
import JWTObject from "tenshi/objects/JWTObject";
import HttpAction from "tenshi/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "tenshi/consts/Const";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import ConfigManager from "tenshi/config/ConfigManager";

/*
    The platform console of the companies, at the door of every request (multi-tenant, called by StartMiddleware after the JWT was
    checked):

      suspended company   a token of it answers 403 organization_suspended. The sessions of a suspended company end when it is
                          suspended, so this only catches what that did not (a token signed in the same second, another process
                          that did not see the change yet). The routes a person needs to switch out of it are open.
      support visit       the token of the super admin on a visit to a company carries the claim "sup" (the mode, the visit and the
                          moment it ends). After that moment every request answers 401 support_visit_ended. In "read" mode only
                          GET and HEAD answer (any other method: 403 support_read_only), except ending the visit and switching out.
                          In "write" mode the permissions organization.transfer and organization.close are refused
                          (403 support_not_allowed; see supportDenies, called where the permissions are checked).

    The status of a company is read at most every few seconds per process (a primary key lookup), and forgotten at once when this
    process suspends or reactivates it.
*/

/** What a support visit may do (TENANCY.SUPPORT_ACCESS when the visit started). */
export type SupportMode = "read" | "write";

/** The claim "sup" of a token of a support visit: m = mode, v = id of the visit, u = when it ends (seconds since 1970). */
export interface SupportClaim {
    m: SupportMode;
    v: string;
    u: number;
}

/** The permissions a visit in "write" mode never has: handing the company over and closing it. */
export const SUPPORT_DENIED_PERMISSIONS: ReadonlyArray<string> = Object.freeze(["organization.transfer", "organization.close"]);

/** The routes a person (or a support visit) may use in a suspended company to leave it: the context, the list and the switch. */
const SWITCH_OUT_ROUTES: ReadonlyArray<{ method: string; path: string }> = Object.freeze([
    { method: "GET", path: "/me/context" },
    { method: "GET", path: "/me/organizations" },
    { method: "GET", path: "/me/organizations/by-domain" },
    { method: "POST", path: "/me/organization" },
]);

/** Ending the visit is allowed in read mode too. */
const END_VISIT_ROUTE = { method: "POST", path: "/organization/support_session/end" };

/** How long a process keeps the status of a company it read. */
const STATUS_CACHE_MS = 5000;

const statuses = new Map<string, { status: string | null; at: number }>();

/** The claim "sup" of [source] (a verified token), or null when it has none (or in single mode). */
export function supportOfToken(source: Partial<JWTObject> | null | undefined): SupportClaim | null {
    const sup: any = source?.sup;
    if (!isMultiTenant() || sup === null || typeof sup !== "object") return null;
    if ((sup.m !== "read" && sup.m !== "write") || typeof sup.v !== "string" || sup.v === "" || typeof sup.u !== "number") return null;
    return { m: sup.m, v: sup.v, u: sup.u };
}

/** Whether the token of [jwt] is a support visit that may not use [permission] (write mode: transfer and close). */
export function supportDenies(jwt: Partial<JWTObject> | null | undefined, permission: string): boolean {
    return supportOfToken(jwt) !== null && SUPPORT_DENIED_PERMISSIONS.includes(permission);
}

/** The answer of a route a support visit may not use. */
export function answerSupportNotAllowed(httpExec: HttpAction): any {
    return httpExec.dynamicErrorMessageDirectly(ConstStatusJson.FORBIDDEN, httpExec.messageOf(ConstMessagesJson.SUPPORT_NOT_ALLOWED), { reason: "support_not_allowed" });
}

/** The status of the company [organizationId] ("active", "suspended", "closed"), or null when it does not exist. Kept a few seconds. */
export async function organizationStatusOf(organizationId: string): Promise<string | null> {
    const seen = statuses.get(organizationId);
    if (seen !== undefined && Date.now() - seen.at < STATUS_CACHE_MS) return seen.status;
    const rows = await (await Database.getInstance()).query("SELECT status FROM organizations WHERE id = ? AND is_deleted = 0 LIMIT 1", [organizationId]);
    const status = rows.length > 0 ? String(rows[0].status) : null;
    statuses.set(organizationId, { status, at: Date.now() });
    return status;
}

/** Forgets what this process knows of the status of a company (all of them without an id): call it after a change of status. */
export function forgetOrganizationStatus(organizationId: string | null = null): void {
    if (organizationId === null) statuses.clear();
    else statuses.delete(organizationId);
}

const routeIs = (req: Request, route: { method: string; path: string }): boolean =>
    req.method === route.method && req.path.replace(/\/+$/, "") === route.path;

/**
 * The checks of the request of [jwt] (see the top). Answers it and returns true when it must stop here; false to go on.
 * Single mode, and a token without a company, are never checked.
 */
export async function platformGuard(req: Request, httpExec: HttpAction, jwt: JWTObject): Promise<boolean> {
    if (!isMultiTenant() || typeof jwt.org !== "string" || jwt.org === "") return false;

    const support = supportOfToken(jwt);
    if (support !== null) {
        // The deployment config rules over the token: "off" ends every visit at once, and "read" never lets a token of "write" write
        const allowed = ConfigManager.getInstance().getConfig().TENANCY.SUPPORT_ACCESS;
        if (support.u * 1000 <= Date.now() || allowed === "off") {
            httpExec.dynamicErrorMessageDirectly(ConstStatusJson.UNAUTHORIZED, httpExec.messageOf(ConstMessagesJson.SUPPORT_VISIT_ENDED), { reason: "support_visit_ended" });
            return true;
        }
        const reads = req.method === "GET" || req.method === "HEAD";
        if ((support.m === "read" || allowed === "read") && !reads && !routeIs(req, END_VISIT_ROUTE) && !SWITCH_OUT_ROUTES.some(route => routeIs(req, route))) {
            httpExec.dynamicErrorMessageDirectly(ConstStatusJson.FORBIDDEN, httpExec.messageOf(ConstMessagesJson.SUPPORT_READ_ONLY), { reason: "support_read_only" });
            return true;
        }
        return false;
    }

    if ((await organizationStatusOf(jwt.org)) === "suspended" && !SWITCH_OUT_ROUTES.some(route => routeIs(req, route))) {
        httpExec.dynamicErrorMessageDirectly(ConstStatusJson.FORBIDDEN, httpExec.messageOf(ConstMessagesJson.ORGANIZATION_IS_SUSPENDED), { reason: "organization_suspended" });
        return true;
    }
    return false;
}
