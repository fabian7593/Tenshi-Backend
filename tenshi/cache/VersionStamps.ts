import { EntityManager } from "typeorm";
import { Database } from "tenshi/persistance/TypeORMConnection";

/*
    Version stamps in the database (table tenshi_cache_versions): the simple way the processes of a
    PM2 cluster learn that something they keep in memory changed in another process.

        stamp "permissions"   the roles and their permissions (tenshi/rbac/PermissionService.ts)
        stamp "roles:<id>"    the roles of one company (roles per company: its copies of the templates and its own roles)
        stamp "sessions"      the revoked tokens and sessions (tenshi/utils/nodeCacheUtils.ts)
        stamp "plans"         the plans and their prices, limits, features and credits (tenshi/billing/PlanCatalog.ts, B1)

    The process that changes something calls bumpStamp(name) (version + 1) and empties its own
    cache at once. The other processes read the stamps (refreshStamps(), one small query) and, when
    a version moved, empty their cache too. No restart, no message broker.

    The cache namespaces made with a stamp (tenshi/cache/CacheStore.ts) use a stamp of their
    own, "cache:<namespace>" (the udc list, the AI answers...); the permissions and the plans keep
    their stamps and are cached by namespaces that follow them.
*/

export type StampName = "permissions" | "sessions" | "plans" | `cache:${string}` | `roles:${string}`;

/** The last value read of each stamp. */
const known = new Map<string, number>();
let readAt = 0;

/**
 * Reads every stamp (one query) and remembers them. When the table cannot be read (an old database
 * without the migration), the values already known stay.
 */
export async function refreshStamps(): Promise<void> {
    try {
        const dataSource = await Database.getInstance();
        const rows = await dataSource.query("SELECT `name`, `version` FROM `tenshi_cache_versions`");
        for (const row of rows ?? []) {
            known.set(String(row.name), Number(row.version) || 0);
        }
    } catch {
        // Nothing new: the caches keep their own expiry
    }
    readAt = Date.now();
}

/** The last value read of [name] (0 before the first read). */
export function stampOf(name: StampName): number {
    return known.get(name) ?? 0;
}

/** Milliseconds since the stamps were read (Infinity before the first read). */
export function stampsAgeMs(): number {
    return readAt === 0 ? Infinity : Date.now() - readAt;
}

/**
 * Moves [name] to a new version: every other process empties its cache on its next read. Pass the
 * [manager] of a transaction to move it with the change itself (the other processes see the new
 * version only after the commit).
 */
export async function bumpStamp(name: StampName, manager: EntityManager | null = null): Promise<void> {
    const target = manager ?? (await Database.getInstance()).manager;
    await target.query(
        "INSERT INTO `tenshi_cache_versions` (`name`, `version`) VALUES (?, 1) ON DUPLICATE KEY UPDATE `version` = `version` + 1",
        [name]);
}

/** Tests only: forget the values read (as a process that just started). */
export function clearStampsForTests(): void {
    known.clear();
    readAt = 0;
}
