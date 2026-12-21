import { Between, FindManyOptions, LessThanOrEqual, MoreThanOrEqual, Raw } from "typeorm";
import { Request } from "@TenshiJS/modules/index";
import { auditTopic } from "@TenshiJS/builtin/audit/validations/AuditTopics";

/*
    The filters of GET /audit, from the query string:
      ?user_id=  (who did it, the same as actor_id)
      ?actor_id=  ?action=  ?entity=  ?entity_id=  ?request_id=    exact values
      ?security=true | false                                        only the security events, or only the others
      ?person=ana                                                   a part of the name or email: what they did, or was done to their account
      ?topic=access                                                 what it is about (AuditTopics.ts): nobody has to know the events
      ?from=2026-01-01  ?to=2026-01-31                              a day (the whole day) or a moment (ISO 8601)
    The newest rows come first.
*/

const TEXT_FILTERS = ["actor_id", "action", "entity", "entity_id", "request_id"] as const;

function text(value: unknown): string | null {
    return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** A moment, or a day ("2026-01-31" is the whole day: as a "to" it ends at the end of it). */
function date(value: unknown, end = false): Date | null | "invalid" {
    const raw = text(value);
    if (raw === null) return null;
    const parsed = new Date(end && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw);
    return Number.isNaN(parsed.getTime()) ? "invalid" : parsed;
}

/** The ids of the people whose name or email has [wanted], as a condition of the query (the text goes as a parameter). */
function someoneLike(wanted: string) {
    return Raw(column => `${column} IN (SELECT id FROM users WHERE id = :personId OR email LIKE :person OR CONCAT_WS(' ', first_name, last_name) LIKE :person)`,
        { personId: wanted, person: `%${wanted.replace(/[\\%_]/g, "\\$&")}%` });
}

/** The TypeORM options of the query, or null when a date (or ?security, ?topic) is not valid (the route answers 400). */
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

    const topic = text(req.query.topic);
    if (topic !== null) {
        const condition = auditTopic(topic);
        if (condition === null) return null;
        // An exact ?action= says more than its topic
        where.action ??= condition;
    }

    const from = date(req.query.from);
    const to = date(req.query.to, true);
    if (from === "invalid" || to === "invalid") {
        return null;
    }
    if (from && to) where.created_date = Between(from, to);
    else if (from) where.created_date = MoreThanOrEqual(from);
    else if (to) where.created_date = LessThanOrEqual(to);

    const order = { created_date: "DESC", id: "DESC" } as const;
    const person = text(req.query.person);
    if (person === null) return { where, order };
    // What the person did, or what was done to their account
    return { where: [{ ...where, actor_id: someoneLike(person) }, { ...where, entity: "User", entity_id: someoneLike(person) }], order };
}
