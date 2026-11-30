import NodeCache from "node-cache";
import ConfigManager from "tenshi/config/ConfigManager";
import { Database } from "tenshi/persistance/TypeORMConnection";

/*
    The last activity of a session (user_sessions.last_activity_at) without a write on every request:
    an authenticated request writes it at most once every SESSIONS.ACTIVITY_WRITE_SECONDS (default
    300) per session and process, in the background (the request never waits for it, and a failure
    is ignored: it is only a statistic). The refresh of the token always writes it.
*/

/** session id -> written recently (expires after SESSIONS.ACTIVITY_WRITE_SECONDS) */
const recentlyWritten = new NodeCache({ checkperiod: 120, useClones: false });

/**
 * Notes that the session [sessionId] was used now. Returns whether a write was started (false when
 * it was written a moment ago, the token has no session, or the database is not connected).
 */
export function touchSessionActivity(sessionId: unknown, now: Date = new Date()): boolean {
    if (typeof sessionId !== "string" || sessionId === "") return false;
    const dataSource = Database.current();
    if (dataSource === null || recentlyWritten.get(sessionId) === true) return false;

    const seconds = Number(ConfigManager.getInstance().getConfig().SESSIONS.ACTIVITY_WRITE_SECONDS) || 0;
    if (seconds > 0) {
        recentlyWritten.set(sessionId, true, seconds);
    }
    dataSource.query("UPDATE user_sessions SET last_activity_at = ? WHERE id = ? AND ended_at IS NULL", [now, sessionId])
        .catch(() => undefined);
    return true;
}

/** Tests only: forget which sessions were written. */
export function clearSessionActivityForTests(): void {
    recentlyWritten.flushAll();
}
