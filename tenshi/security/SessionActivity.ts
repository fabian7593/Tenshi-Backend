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

/**
 * What a person is told when the token of a session that was closed on purpose comes back: their sign-in page says
 * why (`data.reason` of the 401). The holder of the token was in that session, so it tells nothing to a stranger.
 */
const NOTICE_OF_END: Readonly<Record<string, string>> = Object.freeze({
    revoked_by_user: "session_closed",
    logout_all: "session_closed",
    revoked_by_admin: "session_closed_by_admin",
    password_changed: "password_changed",
    password_reset: "password_changed",
    account_suspended: "account_suspended",
});

/** The notice of an end reason of user_sessions, or null when the person is not told one. */
export function sessionEndNotice(endReason: string | null): string | null {
    return endReason !== null && Object.prototype.hasOwnProperty.call(NOTICE_OF_END, endReason) ? NOTICE_OF_END[endReason] : null;
}

/** Why the session [sessionId] of [userId] ended, as the notice of the sign-in page (null: not closed, or nothing to tell). */
export async function closedSessionNotice(sessionId: unknown, userId: unknown): Promise<string | null> {
    const dataSource = Database.current();
    if (typeof sessionId !== "string" || sessionId === "" || userId === undefined || userId === null || dataSource === null) return null;
    const rows = await dataSource.query("SELECT end_reason FROM user_sessions WHERE id = ? AND user_id = ? AND ended_at IS NOT NULL LIMIT 1",
        [sessionId, String(userId)]).catch(() => []);
    return sessionEndNotice(rows.length > 0 && typeof rows[0].end_reason === "string" ? rows[0].end_reason : null);
}

/** Tests only: forget which sessions were written. */
export function clearSessionActivityForTests(): void {
    recentlyWritten.flushAll();
}
