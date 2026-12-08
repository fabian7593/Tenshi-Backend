import { agencyEnabled } from "@TenshiJS/tenancy/AgencyAccess";
import { Database } from "@TenshiJS/persistance/TypeORMConnection";

/*
    What the people of a client workspace must not learn about its agency (2.1l.2). The agency people have no rows in the workspace, but
    they leave their ids and names as AUTHORS of rows that do exist (who invited a person, who added a member). This is the one place
    that blanks those fields: an author who belongs to the agency of the workspace shows as null.
*/

/** The fields of an answer that name who made a row. */
const AUTHOR_FIELDS = ["added_by", "invited_by", "created_by"] as const;

/** Which of [userIds] are people of the agency that owns the workspace [organizationId] (none when it has no agency or the shape is off). */
export async function agencyPeopleAmong(organizationId: string | null, userIds: Array<string | null | undefined>): Promise<Set<string>> {
    const ids = [...new Set(userIds.filter((id): id is string => typeof id === "string" && id !== ""))];
    if (!agencyEnabled() || organizationId === null || ids.length === 0) return new Set();
    const rows: Array<{ user_id: string }> = await (await Database.getInstance()).query(
        "SELECT DISTINCT m.user_id FROM organizations c INNER JOIN organization_members m ON m.organization_id = c.parent_id AND m.user_id IN (?) " +
        "AND m.status <> 'removed' AND m.is_deleted = 0 WHERE c.id = ? AND c.parent_id IS NOT NULL", [ids, organizationId]);
    return new Set(rows.map(row => String(row.user_id)));
}

/** [rows] (answers of the members, invitations...) with the author fields and invited_by_name null where the author is of the agency. */
export async function hideAgencyAuthors<T extends Record<string, any>>(organizationId: string | null, rows: T[]): Promise<T[]> {
    const team = await agencyPeopleAmong(organizationId, rows.flatMap(row => AUTHOR_FIELDS.map(field => row[field])));
    if (team.size === 0) return rows;
    return rows.map(row => {
        const copy: Record<string, any> = { ...row };
        for (const field of AUTHOR_FIELDS) {
            if (typeof copy[field] === "string" && team.has(copy[field])) {
                copy[field] = null;
                if (field === "invited_by" && "invited_by_name" in copy) copy.invited_by_name = null;
            }
        }
        return copy as T;
    });
}
