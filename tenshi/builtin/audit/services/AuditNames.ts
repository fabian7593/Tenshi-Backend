import { Database } from "@TenshiJS/persistance/TypeORMConnection";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { roleNameIn } from "@TenshiJS/rbac/RoleTexts";
import { Language } from "@TenshiJS/i18n/Languages";

/*
    The names behind the ids of the audit trail, for whoever reads it: who did it and on whom or on what. The
    trail keeps ids (they never change and the privacy flow anonymizes them); the names are read when it is
    shown, one query per table for the whole page. What no longer exists comes without a name.
*/

/** A person of the trail. */
export interface AuditPerson { id: string; name: string; email: string }

/** What one row was about: a person, a company, a role, a plan, or anything else that has a name in its details. */
export interface AuditSubject {
    kind: "person" | "company" | "role" | "plan" | "other";
    name: string;
    /** Only of a person */
    email: string | null;
}

export interface AuditRowNames {
    actor: AuditPerson | null;
    about: AuditSubject | null;
    /** The company where it happened, when it was about somebody or something inside it */
    company: string | null;
    /** The role that was given, taken or changed, when the row is about one */
    role: string | null;
}

type Details = Record<string, unknown>;

/** The details of a row as an object ({} when there are none, or the text is not JSON). */
export function auditDetails(row: Pick<AuditLog, "changes">): Details {
    try {
        const parsed = row.changes ? JSON.parse(row.changes) : null;
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

const text = (value: unknown): string | null =>
    (typeof value === "string" || typeof value === "number") && String(value).trim() !== "" ? String(value).trim() : null;

/** The person a row is about: the account itself, or the member of a company it names. */
const personOf = (row: AuditLog, details: Details): string | null =>
    row.entity === "User" ? row.entity_id : text(details.user_id ?? details.userId);

/** The company a row is about, or the one where it happened. */
const companyOf = (row: AuditLog, details: Details): string | null =>
    text(details.client_id) ?? (row.entity === "Organization" ? row.entity_id : text(details.organization_id ?? details.organizationId ?? details.to));

/** A name written in the details: of the thing itself, or of what was saved. */
function nameInDetails(details: Details): string | null {
    const saved = details.changes !== null && typeof details.changes === "object" ? details.changes as Details : {};
    for (const source of [details, saved]) {
        for (const key of ["name", "title", "source", "subject", "domain", "code"]) {
            const value = source[key];
            const now = value !== null && typeof value === "object" ? (value as Details).to : value;
            const found = typeof now === "string" ? text(now) : null;
            if (found !== null) return found.slice(0, 160);
        }
    }
    return null;
}

/** The names of a page of the trail, in the same order. */
export async function auditNames(rows: AuditLog[], language: Language): Promise<AuditRowNames[]> {
    const details = rows.map(auditDetails);
    const people = await peopleOf(rows.flatMap((row, index) => [row.actor_id, personOf(row, details[index])]));
    const companies = await namesIn("organizations", rows.map((row, index) => companyOf(row, details[index])));
    const plans = await namesIn("plans", details.map(detail => text(detail.planId ?? detail.plan_id)));
    const roles = new Map((await getPermissionService().roles()).map(role => [role.code, roleNameIn(role, language)]));

    return rows.map((row, index) => {
        const detail = details[index];
        const person = people.get(personOf(row, detail) ?? "");
        const company = companies.get(companyOf(row, detail) ?? "") ?? null;
        const plan = plans.get(text(detail.planId ?? detail.plan_id) ?? "");
        const role = row.entity === "Role" ? roles.get(row.entity_id ?? "") : undefined;
        const other = nameInDetails(detail);

        let about: AuditSubject | null = null;
        if (role) about = { kind: "role", name: role, email: null };
        else if (row.entity === "User" || (row.entity === "Organization" && person !== undefined && person.id !== row.actor_id)) {
            about = person === undefined ? null : { kind: "person", name: person.name, email: person.email };
        }
        else if (row.entity === "Organization") about = company === null ? null : { kind: "company", name: company, email: null };
        else if (plan) about = { kind: "plan", name: plan, email: null };
        else if (other !== null) about = { kind: "other", name: other, email: null };

        const given = detail.role_code !== null && typeof detail.role_code === "object" ? text((detail.role_code as Details).to) : text(detail.role_code);
        return {
            actor: people.get(row.actor_id ?? "") ?? null, about, company: about?.kind === "company" ? null : company,
            role: row.entity === "Role" ? null : roles.get(given ?? "") ?? null,
        };
    });
}

async function peopleOf(ids: Array<string | null>): Promise<Map<string, AuditPerson>> {
    const rows = await rowsOf("SELECT id, first_name, last_name, email FROM users WHERE id IN (?)", ids);
    return new Map(rows.map(row => [String(row.id), {
        id: String(row.id), name: `${row.first_name ?? ""} ${row.last_name ?? ""}`.trim(), email: String(row.email ?? ""),
    }]));
}

async function namesIn(table: "organizations" | "plans", ids: Array<string | null>): Promise<Map<string, string>> {
    const rows = await rowsOf(`SELECT id, name FROM ${table} WHERE id IN (?)`, ids);
    return new Map(rows.map(row => [String(row.id), String(row.name ?? "")]));
}

/** The rows of [sql] for the ids that are there (no query when there are none). */
async function rowsOf(sql: string, ids: Array<string | null>): Promise<any[]> {
    const asked = [...new Set(ids.filter((id): id is string => id !== null && id !== ""))];
    if (asked.length === 0) return [];
    return (await Database.getInstance()).query(sql, [asked]);
}
