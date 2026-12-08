import { randomUUID } from "crypto";
import { DataSource, EntityManager } from "typeorm";
import type { ModuleRegistry } from "tenshi/modules/ModuleRegistry";
import { quoteIdentifier } from "tenshi/persistance/MigrationHelpers";
import { billingOwnedTables } from "tenshi/tenancy/BillingOwnerMove";
import { fillMissingSlugs } from "tenshi/tenancy/OrgSlugFill";

/*
    The part of `npm run tenancy:to-multi --strategy=per-user` that is about rows (the command is in
    tenshi/tenancy/TenancyMigration.ts): every account that is not the super admin and is not an active member of an
    organization becomes the owner of an organization of its own, and the rows without organization of every tenant
    entity go to the organization of the account they belong to.

    Whose a row is comes from the declaration of the module (defineModule tenantEntities, `ownedBy`): the column with the
    id of the account, or the parent the row follows (a chunk follows its document, the document follows its account).
    Nothing is guessed: a table with rows without organization whose module does not say whose they are stops the
    move, and a row whose account does not exist, is deleted or is the super admin stays without organization and is
    listed. The tables of billing and credits are not filled here: moveBillingOwners moves them.

    Everything is SQL on sets: the organizations and memberships go in batches of 1 000, every table is one UPDATE ... JOIN
    (through its ownership chain), so 50 000 accounts are about a hundred statements, not 50 000 round trips.
*/

/** Accounts per INSERT. */
const BATCH = 1000;
/** Ids of the accounts that stay without organization shown per table. */
const SAMPLE = 10;

const quoted = quoteIdentifier;

/** Whose the rows of a table are, in database names. */
export interface TableOwner {
    /** The column with the id of the account */
    userColumn: string | null;
    /** The parent the row follows: its table, its key, and the column of this table that points to it */
    parentEntity: string | null;
    parentTable: string | null;
    parentKey: string | null;
    column: string | null;
    /** The column that holds the owner of the quota (follows the tenant column) */
    billingColumn: string | null;
    /** Only the rows with this value follow the rule */
    when: { column: string; equals: string } | null;
}

/** A table of a tenant entity with its tenant column and, when declared, whose its rows are. */
export interface TenantTableInfo {
    entity: string;
    table: string;
    column: string;
    owner: TableOwner | null;
    /** Why the declaration cannot be used (a column that does not exist) */
    problem: string | null;
}

/** What the move does with the rows of one table. */
export interface PerUserTablePlan {
    table: string;
    column: string;
    rowsWithoutOrganization: number;
    /** Rows that go to the organization of their account */
    rowsToFill: number;
    /** Rows with no clear account: they stay without organization and are listed */
    rowsLeftOut: number;
    /** "rows": filled here; "billing": moved with the billing records (moveBillingOwners) */
    handledBy: "rows" | "billing";
}

export interface PerUserPlan {
    /** Accounts that get an organization of their own */
    newOrganizations: number;
    tables: PerUserTablePlan[];
    problems: string[];
}

/** Rows that stay without organization after the move, per table (nothing is deleted: the owner decides). */
export interface LeftOutRows {
    table: string;
    rows: number;
    /** Some of the account ids of those rows (the ones that exist) */
    accounts: string[];
}

export interface PerUserResult {
    organizationsCreated: number;
    membershipsCreated: number;
    rowsFilled: Array<{ table: string; rows: number }>;
    leftOut: LeftOutRows[];
}

/** The tables and tenant columns of the tenant entities this connection knows, with whose their rows are. */
export function tenantTableInfos(dataSource: DataSource, registry: Pick<ModuleRegistry, "tenantEntities">): TenantTableInfo[] {
    const tables = new Map<string, TenantTableInfo>();
    const columnOf = (metadata: ReturnType<DataSource["getMetadata"]>, name: string) =>
        (metadata.findColumnWithPropertyName(name) ?? metadata.columns.find(column => column.databaseName === name))?.databaseName ?? null;
    for (const { entity, column, ownedBy } of registry.tenantEntities()) {
        if (!dataSource.hasMetadata(entity as any)) continue;
        const metadata = dataSource.getMetadata(entity as any);
        const found = metadata.findColumnWithPropertyName(column);
        if (!found) continue;
        const info: TenantTableInfo = { entity: metadata.name, table: metadata.tableName, column: found.databaseName, owner: null, problem: null };
        if (ownedBy) {
            const missing: string[] = [];
            const own = (name: string | undefined): string | null => {
                if (name === undefined) return null;
                const resolved = columnOf(metadata, name);
                if (resolved === null) missing.push(name);
                return resolved;
            };
            const owner: TableOwner = {
                userColumn: own(ownedBy.userColumn), parentEntity: null, parentTable: null, parentKey: null, column: own(ownedBy.column),
                billingColumn: own(ownedBy.billingColumn), when: null,
            };
            if (ownedBy.onlyWhen) {
                const whenColumn = own(ownedBy.onlyWhen.column);
                if (whenColumn !== null) owner.when = { column: whenColumn, equals: ownedBy.onlyWhen.equals };
            }
            if (ownedBy.parent !== undefined) {
                if (dataSource.hasMetadata(ownedBy.parent as any)) {
                    const parent = dataSource.getMetadata(ownedBy.parent as any);
                    owner.parentEntity = parent.name;
                    owner.parentTable = parent.tableName;
                    owner.parentKey = columnOf(parent, ownedBy.parentColumn ?? "id");
                    if (owner.parentKey === null) missing.push(`${parent.name}.${ownedBy.parentColumn ?? "id"}`);
                } else {
                    missing.push("the parent entity");
                }
            }
            info.owner = owner;
            info.problem = missing.length > 0 ? `its ownedBy names ${missing.map(name => `"${name}"`).join(", ")}, which ${missing.length > 1 ? "do" : "does"} not exist` : null;
        }
        tables.set(info.table, info);
    }
    return [...tables.values()];
}

/** The SQL that finds the account of a row of a table: its joins, the expression with the account id and the conditions. */
interface OwnerPath {
    joins: string;
    user: string;
    /** `onlyWhen` conditions: SQL with one `?` each, in order */
    conditions: Array<{ sql: string; param: string }>;
}

/** The path from a row (alias [alias]) to the id of its account, or why there is none. */
function pathOf(infos: Map<string, TenantTableInfo>, info: TenantTableInfo, alias: string, depth: number): OwnerPath | string {
    if (info.problem !== null) return `${info.table}: ${info.problem}`;
    const owner = info.owner;
    if (owner === null) return `${info.table}: its module does not say whose its rows are`;
    const conditions: OwnerPath["conditions"] = owner.when ? [{ sql: `${alias}.${quoted(owner.when.column)} = ?`, param: owner.when.equals }] : [];
    if (owner.userColumn !== null) return { joins: "", user: `${alias}.${quoted(owner.userColumn)}`, conditions };
    if (depth >= 5 || owner.parentTable === null || owner.column === null || owner.parentKey === null) {
        return `${info.table}: the chain of parents is too long or circular`;
    }
    const parent = infos.get(owner.parentTable);
    if (!parent) return `${info.table}: its parent ${owner.parentEntity} is not a tenant entity (declare it in tenantEntities with its ownedBy)`;
    const next = `p${depth + 1}`;
    const up = pathOf(infos, parent, next, depth + 1);
    if (typeof up === "string") return up;
    return {
        joins: ` LEFT JOIN ${quoted(parent.table)} ${next} ON ${next}.${quoted(owner.parentKey)} = ${alias}.${quoted(owner.column)}${up.joins}`,
        user: up.user,
        conditions: [...conditions, ...up.conditions],
    };
}

/** The condition of an account that can own an organization (not deleted, not the super admin), on the alias `u`. */
function eligible(superRole: string | null): { sql: string; params: unknown[] } {
    return superRole ? { sql: "u.is_deleted = 0 AND u.role_code <> ?", params: [superRole] } : { sql: "u.is_deleted = 0", params: [] };
}

/** The accounts that get an organization: eligible and not an active member of an organization that is not deleted. */
function withoutOrganization(superRole: string | null): { sql: string; params: unknown[] } {
    const accounts = eligible(superRole);
    return {
        sql: `${accounts.sql} AND NOT EXISTS (SELECT 1 FROM organization_members m INNER JOIN organizations o ON o.id = m.organization_id AND o.is_deleted = 0 ` +
             "WHERE m.user_id = u.id AND m.status = 'active' AND m.is_deleted = 0)",
        params: accounts.params,
    };
}

/** What the per-user move would do (nothing is changed) and what stops it. */
export async function planPerUser(dataSource: DataSource, infosList: TenantTableInfo[], superRole: string | null): Promise<PerUserPlan> {
    const infos = new Map(infosList.map(info => [info.table, info]));
    const billing = new Set(billingOwnedTables());
    const problems: string[] = [];
    const tables: PerUserTablePlan[] = [];
    const accounts = withoutOrganization(superRole);
    const [{ total: newOrganizations }] = await dataSource.query(`SELECT COUNT(*) AS total FROM users u WHERE ${accounts.sql}`, accounts.params);

    for (const info of infosList) {
        const [{ total }] = await dataSource.query(`SELECT COUNT(*) AS total FROM ${quoted(info.table)} WHERE ${quoted(info.column)} IS NULL`);
        const rows = Number(total);
        const entry: PerUserTablePlan = { table: info.table, column: info.column, rowsWithoutOrganization: rows, rowsToFill: 0, rowsLeftOut: rows, handledBy: "rows" };
        tables.push(entry);
        if (billing.has(info.table)) {
            // The records of billing and credits follow their owner (moveBillingOwners)
            entry.handledBy = "billing";
            entry.rowsLeftOut = 0;
            continue;
        }
        if (rows === 0) continue;
        const path = info.owner === null
            ? `${info.table} has ${rows} row(s) without an organization and its module does not say whose they are: declare ownedBy in its tenantEntities ` +
              "(userColumn, or parent), or use --strategy=shared"
            : pathOf(infos, info, "t", 0);
        if (typeof path === "string") {
            problems.push(path);
            continue;
        }
        const owner = eligible(superRole);
        const when = path.conditions.map(condition => condition.sql).join(" AND ") || "1 = 1";
        const [{ fill }] = await dataSource.query(
            `SELECT COALESCE(SUM(CASE WHEN ${when} AND u.id IS NOT NULL THEN 1 ELSE 0 END), 0) AS fill FROM ${quoted(info.table)} t${path.joins} ` +
            `LEFT JOIN users u ON u.id = ${path.user} AND ${owner.sql} WHERE t.${quoted(info.column)} IS NULL`,
            [...path.conditions.map(condition => condition.param), ...owner.params]);
        entry.rowsToFill = Number(fill);
        entry.rowsLeftOut = rows - entry.rowsToFill;
    }
    return { newOrganizations: Number(newOrganizations), tables, problems };
}

/** The name of the organization of an account: its first and last name, else the part of its email before the @ (150 characters at most). */
export function organizationNameOf(account: { first_name?: string | null; last_name?: string | null; email?: string | null }): string {
    const person = `${account.first_name ?? ""} ${account.last_name ?? ""}`.trim().replace(/\s+/g, " ");
    const local = String(account.email ?? "").split("@")[0].trim();
    return (person || local || "Organization").slice(0, 150);
}

/**
 * Runs the per-user move inside the transaction of the command ([manager]): the organizations and owner memberships of
 * the accounts that have none, then the rows of every table of [plan] that can be filled, then the rows that stay
 * without organization. The billing records are not touched here.
 */
export async function runPerUser(manager: EntityManager, infosList: TenantTableInfo[], plan: PerUserPlan,
                                 options: { ownerRole: string; superRole: string | null }): Promise<PerUserResult> {
    const infos = new Map(infosList.map(info => [info.table, info]));
    const accounts = withoutOrganization(options.superRole);
    const found: Array<{ id: string; first_name: string | null; last_name: string | null; email: string | null }> = await manager.query(
        `SELECT u.id, u.first_name, u.last_name, u.email FROM users u WHERE ${accounts.sql} ORDER BY u.created_date, u.id`, accounts.params);
    let organizationsCreated = 0;
    let membershipsCreated = 0;
    for (let start = 0; start < found.length; start += BATCH) {
        const batch = found.slice(start, start + BATCH).map(account => ({ account, organizationId: randomUUID() }));
        await manager.query("INSERT INTO organizations (id, name, status, created_by) VALUES ?",
            [batch.map(item => [item.organizationId, organizationNameOf(item.account), "active", item.account.id])]);
        const inserted = await manager.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES ?",
            [batch.map(item => [item.organizationId, item.account.id, options.ownerRole, "active", item.account.id])]);
        organizationsCreated += batch.length;
        membershipsCreated += Number(inserted?.affectedRows ?? batch.length);
    }
    // 2.1l.1: every company has a slug (the address of its sign-in page)
    if (organizationsCreated > 0) await fillMissingSlugs(manager);

    const rowsFilled: Array<{ table: string; rows: number }> = [];
    const leftOut: LeftOutRows[] = [];
    const owner = eligible(options.superRole);
    for (const entry of plan.tables) {
        if (entry.handledBy !== "rows" || entry.rowsWithoutOrganization === 0) continue;
        const info = infos.get(entry.table)!;
        const path = pathOf(infos, info, "t", 0) as OwnerPath;
        const where = ["t." + quoted(info.column) + " IS NULL", ...path.conditions.map(condition => condition.sql)].join(" AND ");
        const billingColumn = info.owner?.billingColumn ?? null;
        const set = [`t.${quoted(info.column)} = tm.organization_id`];
        if (billingColumn !== null) {
            set.push(`t.${quoted(billingColumn)} = CASE WHEN t.${quoted(billingColumn)} = ${path.user} THEN tm.organization_id ELSE t.${quoted(billingColumn)} END`);
        }
        // Only an account with exactly ONE active organization: with several (a run on a project that already has many)
        // there is no clear answer, so its rows stay without organization and are listed below
        const updated = await manager.query(
            `UPDATE ${quoted(info.table)} t${path.joins} INNER JOIN users u ON u.id = ${path.user} AND ${owner.sql} ` +
            "INNER JOIN (SELECT m.user_id, MIN(m.organization_id) AS organization_id FROM organization_members m " +
            "INNER JOIN organizations o ON o.id = m.organization_id AND o.is_deleted = 0 " +
            "WHERE m.status = 'active' AND m.is_deleted = 0 GROUP BY m.user_id HAVING COUNT(*) = 1) tm ON tm.user_id = u.id " +
            `SET ${set.join(", ")} WHERE ${where}`,
            [...owner.params, ...path.conditions.map(condition => condition.param)]);
        rowsFilled.push({ table: info.table, rows: Number(updated?.affectedRows ?? 0) });

        const [{ total }] = await manager.query(`SELECT COUNT(*) AS total FROM ${quoted(info.table)} WHERE ${quoted(info.column)} IS NULL`);
        if (Number(total) === 0) continue;
        const sample: Array<{ id: string | null }> = await manager.query(
            `SELECT DISTINCT ${path.user} AS id FROM ${quoted(info.table)} t${path.joins} WHERE t.${quoted(info.column)} IS NULL AND ${path.user} IS NOT NULL LIMIT ${SAMPLE}`);
        leftOut.push({ table: info.table, rows: Number(total), accounts: sample.map(row => String(row.id)) });
    }
    return { organizationsCreated, membershipsCreated, rowsFilled, leftOut };
}
