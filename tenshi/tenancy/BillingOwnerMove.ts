import { EntityManager } from "typeorm";
import { quoteIdentifier } from "tenshi/persistance/MigrationHelpers";

/*
    Who owns the billing records changes with the tenancy mode (tenshi/billing/BillingOwner.ts):

      single mode   the user
      multi mode    the organization

    `npm run tenancy:to-multi` moves what a user owns (the current subscription with its changes and periods, the
    usage counters, the free trial, the redeemed coupons and the credit wallet with its ledger) to the organization
    the user OWNS; `npm run tenancy:to-single` moves it back, from an organization to its owner. Nothing is deleted:
    a move is an UPDATE of the owner columns, inside the transaction of the command, and it can run again (what was
    moved is not found the second time).

    It never guesses. An owner whose case has no clear answer is left as it is and listed in the summary:
      - a user who owns no organization, or owns several (to-multi);
      - an organization with no active owner, or with several (either way);
      - both sides already hold the same kind of record (two current subscriptions, two wallets, two trials,
        the same usage counter): the records are not merged.
    A skipped owner keeps ALL of its records where they are (a subscription is never split from its wallet).

    It works on sets, not on one owner at a time: the owners are taken in chunks of 500 and each chunk is a handful of
    UPDATE ... JOIN statements (the new owner is found through the owner membership), so 50 000 owners are about 2 000
    statements, not 600 000.
*/

/** The direction of a move: the owners are users and go to organizations, or the other way. */
export type BillingDirection = "to-organization" | "to-user";

/** One owner whose records were moved, and how many rows of each table. */
export interface BillingMoved {
    from: string;
    to: string;
    rows: Record<string, number>;
}

/** One owner that was left as it is, and why (each text says what is going on). */
export interface BillingSkipped {
    ownerId: string;
    reason: string;
}

/** What a move did (the audit and the command print it). */
export interface BillingMoveSummary {
    direction: BillingDirection;
    moved: BillingMoved[];
    skipped: BillingSkipped[];
}

/** Tables whose rows carry the owner in `owner_id` (and the organization in `tenant_id`). */
const OWNER_ID_TABLES = ["usage_counters", "billing_trials", "coupon_redemptions", "subscription_changes", "subscription_periods", "subscription_free_charges"];
/** Tables of a wallet: they follow it by `wallet_id` and carry only the organization. */
const WALLET_CHILDREN = ["credit_ledger", "credit_reservations", "credit_lots"];

/** An owner and the table it can be found in. */
interface Side {
    id: string;
    /** "user" or "organization": the `owner_type` of a wallet */
    type: "user" | "organization";
}

/** Every table whose rows this move owns (the tenancy move does not fill them a second time). */
export function billingOwnedTables(): string[] {
    return ["subscriptions", "credit_wallets", ...OWNER_ID_TABLES, ...WALLET_CHILDREN];
}

/** The tables of the billing and credits modules that exist in this database (a module that is off has none). */
export async function existingBillingTables(manager: EntityManager): Promise<string[]> {
    const wanted = billingOwnedTables();
    const rows: Array<{ name: string }> = await manager.query(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN (?)", [wanted]);
    return rows.map(row => String(row.name));
}

/** The active owners of every organization that is not deleted: organization -> its owners, user -> its organizations. */
async function ownersOfOrganizations(manager: EntityManager, ownerRole: string):
        Promise<{ ownersOf: Map<string, string[]>; organizationsOf: Map<string, string[]> }> {
    const rows: Array<{ organization_id: string; user_id: string }> = await manager.query(
        "SELECT m.organization_id, m.user_id FROM organization_members m " +
        "INNER JOIN organizations o ON o.id = m.organization_id AND o.is_deleted = 0 " +
        "WHERE m.role_code = ? AND m.status = 'active' AND m.is_deleted = 0 ORDER BY m.organization_id, m.user_id", [ownerRole]);
    const ownersOf = new Map<string, string[]>();
    const organizationsOf = new Map<string, string[]>();
    for (const row of rows) {
        const organization = String(row.organization_id);
        const user = String(row.user_id);
        ownersOf.set(organization, [...(ownersOf.get(organization) ?? []), user]);
        organizationsOf.set(user, [...(organizationsOf.get(user) ?? []), organization]);
    }
    return { ownersOf, organizationsOf };
}

/** Every owner id that holds a record, among the ones that really are [type] (a user id or an organization id). */
async function ownersWithRecords(manager: EntityManager, tables: Set<string>, type: Side["type"]): Promise<string[]> {
    const found = new Set<string>();
    const collect = async (sql: string, params: unknown[] = []) => {
        for (const row of await manager.query(sql, params)) found.add(String(row.owner));
    };
    if (tables.has("subscriptions")) await collect("SELECT DISTINCT current_owner AS owner FROM subscriptions WHERE current_owner IS NOT NULL");
    if (tables.has("credit_wallets")) await collect("SELECT DISTINCT owner_id AS owner FROM credit_wallets WHERE owner_type = ?", [type]);
    for (const table of OWNER_ID_TABLES) {
        if (tables.has(table)) await collect(`SELECT DISTINCT owner_id AS owner FROM ${quoteIdentifier(table)}`);
    }
    if (found.size === 0) return [];
    // Ids of the other kind (a user id in multi mode and the like) are not touched
    const source = type === "user" ? "users" : "organizations";
    const real: string[] = [];
    for (const part of chunksOf([...found], 5000)) {
        const rows: Array<{ id: string }> = await manager.query(`SELECT id FROM ${quoteIdentifier(source)} WHERE id IN (?)`, [part]);
        real.push(...rows.map(row => String(row.id)));
    }
    return real.sort();
}

const CHUNK = 500;

function chunksOf<T>(items: T[], size = CHUNK): T[][] {
    const result: T[][] = [];
    for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
    return result;
}

/**
 * The join that finds, for the owner written in [expression], the owner on the other side: the one active member with the
 * owner role of an organization that is not deleted. `target` is the column of the new owner.
 */
function targetJoin(direction: BillingDirection, ownerRole: string, expression: string): { sql: string; target: string; params: unknown[] } {
    const source = direction === "to-organization" ? "user_id" : "organization_id";
    const target = direction === "to-organization" ? "organization_id" : "user_id";
    return {
        sql: ` INNER JOIN organization_members tm ON tm.${source} = ${expression} AND tm.role_code = ? AND tm.status = 'active' AND tm.is_deleted = 0` +
             " INNER JOIN organizations tg ON tg.id = tm.organization_id AND tg.is_deleted = 0",
        target: `tm.${target}`,
        params: [ownerRole],
    };
}

/** owner id -> number of rows (a GROUP BY query). */
async function countBy(manager: EntityManager, sql: string, params: unknown[]): Promise<Map<string, number>> {
    const rows: Array<{ id: string; total: number | string }> = await manager.query(sql, params);
    return new Map(rows.map(row => [String(row.id), Number(row.total)]));
}

/**
 * The owners (among [ids]) that hold a kind of record the other side holds too, with the kinds (none = they can be
 * moved). One query per kind and per chunk of owners, never one per owner.
 */
async function clashes(manager: EntityManager, tables: Set<string>, direction: BillingDirection, ownerRole: string,
                       from: Side["type"], to: Side["type"], ids: string[]): Promise<Map<string, string[]>> {
    const found = new Map<string, string[]>();
    const note = (rows: Array<{ id: string }>, kind: string) => {
        for (const row of rows) found.set(String(row.id), [...(found.get(String(row.id)) ?? []), kind]);
    };
    if (tables.has("subscriptions")) {
        const t = targetJoin(direction, ownerRole, "a.current_owner");
        note(await manager.query(`SELECT DISTINCT a.current_owner AS id FROM subscriptions a${t.sql} ` +
            `INNER JOIN subscriptions b ON b.current_owner = ${t.target} WHERE a.current_owner IN (?)`, [...t.params, ids]), "a current subscription");
    }
    if (tables.has("credit_wallets")) {
        const t = targetJoin(direction, ownerRole, "a.owner_id");
        note(await manager.query(`SELECT DISTINCT a.owner_id AS id FROM credit_wallets a${t.sql} ` +
            `INNER JOIN credit_wallets b ON b.owner_type = ? AND b.owner_id = ${t.target} WHERE a.owner_type = ? AND a.owner_id IN (?)`,
            [...t.params, to, from, ids]), "a credit wallet");
    }
    if (tables.has("billing_trials")) {
        const t = targetJoin(direction, ownerRole, "a.owner_id");
        note(await manager.query(`SELECT DISTINCT a.owner_id AS id FROM billing_trials a${t.sql} ` +
            `INNER JOIN billing_trials b ON b.owner_id = ${t.target} WHERE a.owner_id IN (?)`, [...t.params, ids]), "a free trial");
    }
    if (tables.has("usage_counters")) {
        const t = targetJoin(direction, ownerRole, "a.owner_id");
        note(await manager.query(`SELECT DISTINCT a.owner_id AS id FROM usage_counters a${t.sql} ` +
            `INNER JOIN usage_counters b ON b.owner_id = ${t.target} AND b.metric = a.metric AND b.period_key = a.period_key ` +
            "WHERE a.owner_id IN (?)", [...t.params, ids]), "a usage counter of the same period");
    }
    return found;
}

/**
 * Moves every record of the owners in [pairs] (from -> to) at once: a few UPDATE ... JOIN statements for the whole chunk
 * (the new owner is found through its owner membership). Returns the rows moved per owner (the organization of the new
 * owner goes to `tenant_id`, null for a user).
 */
async function moveRecords(manager: EntityManager, tables: Set<string>, direction: BillingDirection, ownerRole: string,
                           from: Side["type"], to: Side["type"], pairs: Array<[string, string]>): Promise<Map<string, Record<string, number>>> {
    const ids = pairs.map(pair => pair[0]);
    const tenantOf = direction === "to-organization" ? "tm.organization_id" : "NULL";
    const rows = new Map<string, Record<string, number>>(ids.map(id => [id, {}]));
    const addCounts = (table: string, counts: Map<string, number>) => {
        for (const id of ids) rows.get(id)![table] = (rows.get(id)![table] ?? 0) + (counts.get(id) ?? 0);
    };

    if (tables.has("subscriptions")) {
        addCounts("subscriptions", await countBy(manager, "SELECT current_owner AS id, COUNT(*) AS total FROM subscriptions WHERE current_owner IN (?) GROUP BY current_owner", [ids]));
        if (from === "organization") {
            // Its past subscriptions followed the organization by tenant_id; in single mode they have none
            addCounts("subscriptions", await countBy(manager,
                "SELECT tenant_id AS id, COUNT(*) AS total FROM subscriptions WHERE tenant_id IN (?) AND current_owner IS NULL GROUP BY tenant_id", [ids]));
        }
        const t = targetJoin(direction, ownerRole, "s.current_owner");
        await manager.query(`UPDATE subscriptions s${t.sql} SET s.current_owner = ${t.target}, s.tenant_id = ${tenantOf} WHERE s.current_owner IN (?)`, [...t.params, ids]);
        if (from === "organization") await manager.query("UPDATE subscriptions SET tenant_id = NULL WHERE tenant_id IN (?) AND current_owner IS NULL", [ids]);
    }
    for (const table of OWNER_ID_TABLES) {
        if (!tables.has(table)) continue;
        const name = quoteIdentifier(table);
        addCounts(table, await countBy(manager, `SELECT owner_id AS id, COUNT(*) AS total FROM ${name} WHERE owner_id IN (?) GROUP BY owner_id`, [ids]));
        const t = targetJoin(direction, ownerRole, "x.owner_id");
        await manager.query(`UPDATE ${name} x${t.sql} SET x.owner_id = ${t.target}, x.tenant_id = ${tenantOf} WHERE x.owner_id IN (?)`, [...t.params, ids]);
    }
    if (tables.has("credit_wallets")) {
        const wallets = await countBy(manager, "SELECT owner_id AS id, COUNT(*) AS total FROM credit_wallets WHERE owner_type = ? AND owner_id IN (?) GROUP BY owner_id", [from, ids]);
        addCounts("credit_wallets", wallets);
        for (const table of WALLET_CHILDREN) {
            if (!tables.has(table)) continue;
            const children = await countBy(manager,
                `SELECT w.owner_id AS id, COUNT(*) AS total FROM ${quoteIdentifier(table)} c INNER JOIN credit_wallets w ON w.id = c.wallet_id ` +
                "WHERE w.owner_type = ? AND w.owner_id IN (?) GROUP BY w.owner_id", [from, ids]);
            // Only the owners that hold a wallet carry the key
            for (const id of ids) if ((wallets.get(id) ?? 0) > 0) rows.get(id)![table] = (rows.get(id)![table] ?? 0) + (children.get(id) ?? 0);
        }
        const t = targetJoin(direction, ownerRole, "w.owner_id");
        await manager.query(`UPDATE credit_wallets w${t.sql} SET w.owner_type = ?, w.owner_id = ${t.target}, w.tenant_id = ${tenantOf} WHERE w.owner_type = ? AND w.owner_id IN (?)`,
            [...t.params, to, from, ids]);
        // The rows of a wallet follow it (the wallet carries the organization now)
        for (const table of WALLET_CHILDREN) {
            if (!tables.has(table)) continue;
            await manager.query(`UPDATE ${quoteIdentifier(table)} c INNER JOIN credit_wallets w ON w.id = c.wallet_id SET c.tenant_id = w.tenant_id ` +
                "WHERE w.owner_type = ? AND w.owner_id IN (?)", [to, pairs.map(pair => pair[1])]);
        }
    }
    return rows;
}

/**
 * Moves the billing records between users and organizations (see the top). Run it inside the transaction of the command
 * ([manager]); [ownerRole] is TENANCY.OWNER_ROLE: the owner of an organization is its one active member with that role.
 */
export async function moveBillingOwners(manager: EntityManager, direction: BillingDirection, ownerRole: string): Promise<BillingMoveSummary> {
    const summary: BillingMoveSummary = { direction, moved: [], skipped: [] };
    const tables = new Set(await existingBillingTables(manager));
    const { ownersOf, organizationsOf } = await ownersOfOrganizations(manager, ownerRole);
    const fromType: Side["type"] = direction === "to-organization" ? "user" : "organization";
    const toType: Side["type"] = direction === "to-organization" ? "organization" : "user";

    const movable: Array<[string, string]> = [];
    for (const ownerId of await ownersWithRecords(manager, tables, fromType)) {
        const skip = (reason: string) => summary.skipped.push({ ownerId, reason });
        let targetId: string;
        if (direction === "to-organization") {
            const organizations = organizationsOf.get(ownerId) ?? [];
            if (organizations.length === 0) { skip("the user owns no organization"); continue; }
            if (organizations.length > 1) { skip(`the user owns ${organizations.length} organizations`); continue; }
            targetId = organizations[0];
            const owners = ownersOf.get(targetId) ?? [];
            if (owners.length > 1) { skip(`the organization ${targetId} has ${owners.length} owners`); continue; }
        } else {
            const owners = ownersOf.get(ownerId) ?? [];
            if (owners.length === 0) { skip("the organization has no active owner"); continue; }
            if (owners.length > 1) { skip(`the organization has ${owners.length} owners`); continue; }
            targetId = owners[0];
        }
        movable.push([ownerId, targetId]);
    }
    // Chunks of owners: a handful of statements per chunk, so 50 000 owners are not 50 000 round trips
    for (const pairs of chunksOf(movable)) {
        const clash = await clashes(manager, tables, direction, ownerRole, fromType, toType, pairs.map(pair => pair[0]));
        const free: Array<[string, string]> = [];
        for (const pair of pairs) {
            const kinds = clash.get(pair[0]);
            if (kinds && kinds.length > 0) {
                summary.skipped.push({ ownerId: pair[0],
                    reason: `both ${fromType} ${pair[0]} and ${toType} ${pair[1]} hold ${kinds.join(", ")}: they are not merged` });
            } else {
                free.push(pair);
            }
        }
        if (free.length === 0) continue;
        const rows = await moveRecords(manager, tables, direction, ownerRole, fromType, toType, free);
        for (const [from, to] of free) summary.moved.push({ from, to, rows: rows.get(from)! });
    }
    return summary;
}
