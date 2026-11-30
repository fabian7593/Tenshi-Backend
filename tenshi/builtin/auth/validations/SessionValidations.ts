import { Request } from "@TenshiJS/modules/index";
import { dateQuery, textQuery } from "@TenshiJS/helpers/RequestParams";

/** The longest range of the login report. */
export const MAX_REPORT_DAYS = 366;

/** The filters of GET /reports/logins. */
export interface LoginReportFilters {
    from: Date;
    to: Date;
    userId: string | null;
    /** Multi-tenant: only the sessions of this organization (absent = every one) */
    organizationId?: string;
}

/**
 * ?from=2026-01-01&to=2026-02-01&user_id=&organization_id= : both dates required (ISO 8601), from
 * before to, at most MAX_REPORT_DAYS apart. Returns null when they are not valid (the route answers 400).
 */
export function loginReportFilters(req: Request): LoginReportFilters | null {
    const from = dateQuery(req.query.from);
    const to = dateQuery(req.query.to);
    if (!(from instanceof Date) || !(to instanceof Date) || from.getTime() >= to.getTime()) {
        return null;
    }
    if (to.getTime() - from.getTime() > MAX_REPORT_DAYS * 24 * 60 * 60 * 1000) {
        return null;
    }
    return { from, to, userId: textQuery(req.query.user_id, 100), organizationId: textQuery(req.query.organization_id, 36) ?? undefined };
}
