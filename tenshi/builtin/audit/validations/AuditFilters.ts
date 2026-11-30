import { Between, FindManyOptions, LessThanOrEqual, MoreThanOrEqual } from "typeorm";
import { Request } from "@TenshiJS/modules/index";

/*
    The filters of GET /audit, from the query string:
      ?user_id=  (who did it, the same as actor_id)
      ?actor_id=  ?action=  ?entity=  ?entity_id=  ?request_id=    exact values
      ?security=true | false                                        only the security events, or only the others
      ?from=2026-01-01  ?to=2026-01-31T23:59:59Z                    dates (ISO 8601)
    The newest rows come first.
*/

const TEXT_FILTERS = ["actor_id", "action", "entity", "entity_id", "request_id"] as const;

function text(value: unknown): string | null {
    return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function date(value: unknown): Date | null | "invalid" {
    const raw = text(value);
    if (raw === null) return null;
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? "invalid" : parsed;
}

/** The TypeORM options of the query, or null when a date (or ?security) is not valid (the route answers 400). */
export function auditFilters(req: Request): FindManyOptions | null {
    const where: Record<string, unknown> = {};
    for (const name of TEXT_FILTERS) {
        const value = text(req.query[name]);
        if (value !== null) where[name] = value;
    }
    const userId = text(req.query.user_id);
    if (userId !== null) where.actor_id = userId;

    const security = text(req.query.security);
    if (security !== null) {
        if (security !== "true" && security !== "false") return null;
        where.is_security = security === "true" ? 1 : 0;
    }

    const from = date(req.query.from);
    const to = date(req.query.to);
    if (from === "invalid" || to === "invalid") {
        return null;
    }
    if (from && to) where.created_date = Between(from, to);
    else if (from) where.created_date = MoreThanOrEqual(from);
    else if (to) where.created_date = LessThanOrEqual(to);

    return { where, order: { created_date: "DESC", id: "DESC" } };
}
