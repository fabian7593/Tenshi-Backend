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
const OWNER_ID_TABLES = ["usage_counters", "billing_trials", "coupon_redemptions", "subscription_changes", "subscription_periods"];
/** Tables of a wallet: they follow it by `wallet_id` and carry only the organization. */
const WALLET_CHILDREN = ["credit_ledger", "credit_reservations", "credit_lots"];

/** An owner and the table it can be found in. */
interface Side {
    id: string;
    /** "user" or "organization": the `owner_type` of a wallet */
    type: "user" | "organization";
}

async function count(manager: EntityManager, sql: string, params: unknown[]): Promise<number> {
    const [row] = await manager.query(sql, params);
    return Number(row?.total ?? 0);
}

/** The tables of the billing and credits modules that exist in this database (a module that is off has none). */
export async function existingBillingTables(manager: EntityManager): Promise<string[]> {
    const wanted = ["subscriptions", "credit_wallets", ...OWNER_ID_TABLES, ...WALLET_CHILDREN];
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
    const real: Array<{ id: string }> = await manager.query(`SELECT id FROM ${quoteIdentifier(source)} WHERE id IN (?)`, [[...found]]);
    return real.map(row => String(row.id)).sort();
}

/** The kinds of record that both owners hold and that cannot be merged (empty = they can be moved). */
async function clashes(manager: EntityManager, tables: Set<string>, from: Side, to: Side): Promise<string[]> {
    const found: string[] = [];
    if (tables.has("subscriptions") && await count(manager, "SELECT COUNT(*) AS total FROM subscriptions WHERE current_owner = ?", [from.id]) > 0 &&
        await count(manager, "SELECT COUNT(*) AS total FROM subscriptions WHERE current_owner = ?", [to.id]) > 0) {
        found.push("a current subscription");
    }
    if (tables.has("credit_wallets") &&
        await count(manager, "SELECT COUNT(*) AS total FROM credit_wallets WHERE owner_type = ? AND owner_id = ?", [from.type, from.id]) > 0 &&
        await count(manager, "SELECT COUNT(*) AS total FROM credit_wallets WHERE owner_type = ? AND owner_id = ?", [to.type, to.id]) > 0) {
        found.push("a credit wallet");
    }
    if (tables.has("billing_trials") && await count(manager, "SELECT COUNT(*) AS total FROM billing_trials WHERE owner_id = ?", [from.id]) > 0 &&
        await count(manager, "SELECT COUNT(*) AS total FROM billing_trials WHERE owner_id = ?", [to.id]) > 0) {
        found.push("a free trial");
    }
    if (tables.has("usage_counters") && await count(manager,
        "SELECT COUNT(*) AS total FROM usage_counters a INNER JOIN usage_counters b ON b.metric = a.metric AND b.period_key = a.period_key " +
        "WHERE a.owner_id = ? AND b.owner_id = ?", [from.id, to.id]) > 0) {
        found.push("a usage counter of the same period");
    }
    return found;
}

/** Moves every record of [from] to [to] (the organization of the new owner goes to `tenant_id`, null for a user). */
async function moveRecords(manager: EntityManager, tables: Set<string>, from: Side, to: Side): Promise<Record<string, number>> {
    const tenantId = to.type === "organization" ? to.id : null;
    const rows: Record<string, number> = {};
    const changed = (result: any): number => Number(result?.affectedRows ?? 0);

    if (tables.has("subscriptions")) {
        rows.subscriptions = changed(await manager.query(
            "UPDATE subscriptions SET current_owner = ?, tenant_id = ? WHERE current_owner = ?", [to.id, tenantId, from.id]));
        if (from.type === "organization") {
            // Its past subscriptions followed the organization by tenant_id; in single mode they have none
            rows.subscriptions += changed(await manager.query(
                "UPDATE subscriptions SET tenant_id = NULL WHERE tenant_id = ? AND current_owner IS NULL", [from.id]));
        }
    }
    for (const table of OWNER_ID_TABLES) {
        if (!tables.has(table)) continue;
        rows[table] = changed(await manager.query(`UPDATE ${quoteIdentifier(table)} SET owner_id = ?, tenant_id = ? WHERE owner_id = ?`, [to.id, tenantId, from.id]));
    }
    if (tables.has("credit_wallets")) {
        const wallets: Array<{ id: number }> = await manager.query(
            "SELECT id FROM credit_wallets WHERE owner_type = ? AND owner_id = ?", [from.type, from.id]);
        rows.credit_wallets = 0;
        for (const wallet of wallets) {
            rows.credit_wallets += changed(await manager.query(
                "UPDATE credit_wallets SET owner_type = ?, owner_id = ?, tenant_id = ? WHERE id = ?", [to.type, to.id, tenantId, wallet.id]));
            for (const table of WALLET_CHILDREN) {
                if (!tables.has(table)) continue;
                rows[table] = (rows[table] ?? 0) + changed(await manager.query(`UPDATE ${quoteIdentifier(table)} SET tenant_id = ? WHERE wallet_id = ?`, [tenantId, wallet.id]));
            }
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
        const from: Side = { id: ownerId, type: fromType };
        const to: Side = { id: targetId, type: toType };
        const clash = await clashes(manager, tables, from, to);
        if (clash.length > 0) {
            skip(`both ${from.type} ${ownerId} and ${to.type} ${targetId} hold ${clash.join(", ")}: they are not merged`);
            continue;
        }
        summary.moved.push({ from: from.id, to: to.id, rows: await moveRecords(manager, tables, from, to) });
    }
    return summary;
}
