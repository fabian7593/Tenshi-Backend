import { GenericRepository } from "@TenshiJS/modules/index";
import { SessionEndReason, UserSession } from "@TenshiJS/entity/UserSession";

/** What a refresh needs to know about the refresh token of a session (read with the row locked). */
export interface RefreshState {
    open: boolean;
    /** SHA-256 of the refresh token the session holds now (null = none: the session is not valid) */
    hash: string | null;
    /** The hash of the token it held just before the last rotation, and when that rotation happened */
    previousHash: string | null;
    rotatedAt: Date | null;
    /** The token that replaced it, encrypted (SecretBox) */
    successor: string | null;
}

/** One row of the login report: one user on one day. */
export interface LoginReportRow {
    user_id: string;
    /** YYYY-MM-DD, in the time zone of the database */
    day: string;
    first_login: Date;
    last_login: Date;
    logins: number;
    /** The sum of the length of the sessions that started that day (end, else last activity) */
    session_seconds: number;
}

/*
    The sessions of the users (table user_sessions). Every method runs inside the transaction in
    course, so ending the sessions of a user whose role changes is part of that change.
*/
export default class UserSessionRepository extends GenericRepository {

    constructor() {
        super(UserSession);
    }

    /** The session [sessionId] of [userId], or null (a session of another user is null too). */
    async findOfUser(sessionId: string, userId: string): Promise<UserSession | null> {
        await this.ready();
        return (await this.getRepository().findOne({ where: { id: sessionId, user_id: userId } })) ?? null;
    }

    /** Whether the session is open (not ended and its refresh token not expired), read from the database. */
    async isOpen(sessionId: string, userId: string): Promise<boolean> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT 1 AS open FROM user_sessions WHERE id = ? AND user_id = ? AND ended_at IS NULL AND expires_at > ? LIMIT 1",
            [sessionId, userId, new Date()]);
        return rows.length > 0;
    }

    /** Why the session ended (its end_reason), or null when it is open, has no reason or does not exist. */
    async endReasonOf(sessionId: string, userId: string): Promise<string | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT end_reason FROM user_sessions WHERE id = ? AND user_id = ? AND ended_at IS NOT NULL LIMIT 1", [sessionId, userId]);
        return rows.length > 0 && typeof rows[0].end_reason === "string" ? rows[0].end_reason : null;
    }

    /**
     * Reads the state of the refresh token of a session and locks its row until the transaction in course ends
     * (two refreshes of the same session wait for each other). null = no such session of that user.
     */
    async lockRefreshState(sessionId: string, userId: string, now: Date = new Date()): Promise<RefreshState | null> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT refresh_token_hash AS hash, previous_refresh_hash AS previous_hash, refresh_rotated_at AS rotated_at, refresh_successor AS successor, " +
            "(ended_at IS NULL AND expires_at > ?) AS is_open FROM user_sessions WHERE id = ? AND user_id = ? FOR UPDATE",
            [now, sessionId, userId]);
        if (rows.length === 0) return null;
        return {
            open: Number(rows[0].is_open) === 1, hash: rows[0].hash ?? null, previousHash: rows[0].previous_hash ?? null,
            rotatedAt: rows[0].rotated_at ? new Date(rows[0].rotated_at) : null, successor: rows[0].successor ?? null,
        };
    }

    /**
     * A rotation: the session holds [hash] now and lasts until [expiresAt]; the hash it held is kept as [previousHash] with
     * the time and the successor token ENCRYPTED ([successor], never the token), so a refresh that arrives just after
     * (REUSE_GRACE_SECONDS) gets the same successor. Without a grace window [previousHash] and [successor] are null.
     */
    async rotate(sessionId: string, hash: string, expiresAt: Date, previousHash: string | null, successor: string | null): Promise<void> {
        const manager = await this.getEntityManager();
        const now = new Date();
        await manager.query(
            "UPDATE user_sessions SET refresh_token_hash = ?, expires_at = ?, last_activity_at = ?, previous_refresh_hash = ?, refresh_rotated_at = ?, refresh_successor = ? " +
            "WHERE id = ? AND ended_at IS NULL", [hash, expiresAt, now, previousHash, now, successor, sessionId]);
    }

    /** Saves the hash of the refresh token a session starts with. */
    async setRefreshHash(sessionId: string, hash: string): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE user_sessions SET refresh_token_hash = ? WHERE id = ?", [hash, sessionId]);
    }

    /** Writes the last activity of an open session. */
    async touch(sessionId: string, at: Date = new Date()): Promise<void> {
        const manager = await this.getEntityManager();
        await manager.query("UPDATE user_sessions SET last_activity_at = ? WHERE id = ? AND ended_at IS NULL", [at, sessionId]);
    }

    /** Ends one open session. Returns whether it was open. */
    async endOne(sessionId: string, reason: SessionEndReason, endedBy: string | null): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result = await manager.query(
            "UPDATE user_sessions SET ended_at = ?, end_reason = ?, ended_by = ? WHERE id = ? AND ended_at IS NULL",
            [new Date(), reason, endedBy, sessionId]);
        return Number(result?.affectedRows ?? 0) === 1;
    }

    /** Ends every open session of [userId]. Returns their ids. */
    async endAllOf(userId: string, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT id FROM user_sessions WHERE user_id = ? AND ended_at IS NULL", [userId]);
        const ids: string[] = rows.map((row: any) => String(row.id));
        if (ids.length > 0) {
            await manager.query(
                "UPDATE user_sessions SET ended_at = ?, end_reason = ?, ended_by = ? WHERE id IN (?) AND ended_at IS NULL",
                [new Date(), reason, endedBy, ids]);
        }
        return ids;
    }

    /** Ends every open session of [userId] except [keepSessionId] (null = none is kept). Returns their ids. */
    async endOthersOf(userId: string, keepSessionId: string | null, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query("SELECT id FROM user_sessions WHERE user_id = ? AND ended_at IS NULL", [userId]);
        const ids: string[] = rows.map((row: any) => String(row.id)).filter((id: string) => id !== keepSessionId);
        if (ids.length > 0) {
            await manager.query(
                "UPDATE user_sessions SET ended_at = ?, end_reason = ?, ended_by = ? WHERE id IN (?) AND ended_at IS NULL",
                [new Date(), reason, endedBy, ids]);
        }
        return ids;
    }

    /** The ids of the open sessions of [userId] (not ended, refresh token not expired), the oldest first. */
    async openIdsOf(userId: string, now: Date = new Date()): Promise<string[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT id FROM user_sessions WHERE user_id = ? AND ended_at IS NULL AND expires_at > ? ORDER BY started_at ASC, id ASC", [userId, now]);
        return rows.map((row: any) => String(row.id));
    }

    /** Ends the open sessions in [ids] (the ids of openIdsOf). */
    async endMany(ids: string[], reason: SessionEndReason, endedBy: string | null): Promise<void> {
        if (ids.length === 0) return;
        const manager = await this.getEntityManager();
        await manager.query(
            "UPDATE user_sessions SET ended_at = ?, end_reason = ?, ended_by = ? WHERE id IN (?) AND ended_at IS NULL",
            [new Date(), reason, endedBy, ids]);
    }
    /**
     * Ends every open session in the organization [organizationId] (multi-tenant): of [userId] only,
     * or of every user when it is null. Returns their ids.
     */
    async endAllInOrganization(organizationId: string, userId: string | null, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        const manager = await this.getEntityManager();
        const filter = userId === null ? "organization_id = ?" : "organization_id = ? AND user_id = ?";
        const params = userId === null ? [organizationId] : [organizationId, userId];
        const rows = await manager.query(`SELECT id FROM user_sessions WHERE ${filter} AND ended_at IS NULL`, params);
        const ids: string[] = rows.map((row: any) => String(row.id));
        if (ids.length > 0) {
            await manager.query(
                "UPDATE user_sessions SET ended_at = ?, end_reason = ?, ended_by = ? WHERE id IN (?) AND ended_at IS NULL",
                [new Date(), reason, endedBy, ids]);
        }
        return ids;
    }

    /**
     * 2.1l.2, the agency shape: ends the open sessions that entered a client workspace THROUGH the agency [agencyId] (user_sessions.via_agency_id):
     * of [userId] only, or of everybody when it is null; and of the workspace [clientId] only, or of every one when it is null. A session
     * of a person who is (or became) a member of the client in their own right is never touched. Returns the ids.
     */
    async endAgencyAccess(agencyId: string, userId: string | null, clientId: string | null, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        const manager = await this.getEntityManager();
        const rows = await manager.query(
            "SELECT s.id FROM user_sessions s WHERE s.via_agency_id = ? AND s.ended_at IS NULL " +
            "AND (? IS NULL OR s.user_id = ?) AND (? IS NULL OR s.organization_id = ?)",
            [agencyId, userId, userId, clientId, clientId]);
        const ids: string[] = rows.map((row: any) => String(row.id));
        if (ids.length > 0) {
            await manager.query(
                "UPDATE user_sessions SET ended_at = ?, end_reason = ?, ended_by = ? WHERE id IN (?) AND ended_at IS NULL",
                [new Date(), reason, endedBy, ids]);
        }
        return ids;
    }

    /**
     * 2.1l.2: sets the agency a session entered through (null = a direct membership) when it differs from what is stored (one statement:
     * nothing is written when it is the same). Used by the refresh of the token, so a revocation made after a change in the way the
     * person gets in finds the session. Returns whether the row changed.
     */
    async setViaAgency(sessionId: string, viaAgencyId: string | null): Promise<boolean> {
        const manager = await this.getEntityManager();
        const result: any = await manager.query(
            "UPDATE user_sessions SET via_agency_id = ? WHERE id = ? AND NOT (via_agency_id <=> ?)", [viaAgencyId, sessionId, viaAgencyId]);
        return Number(result?.affectedRows ?? 0) > 0;
    }

    /** The sessions of [userId], the newest first. */
    async listOf(userId: string, page: number, size: number): Promise<{ rows: UserSession[]; total: number }> {
        await this.ready();
        const [rows, total] = await this.getRepository().findAndCount({
            where: { user_id: userId }, order: { started_at: "DESC" }, skip: (page - 1) * size, take: size,
        });
        return { rows, total };
    }

    /**
     * Logins by user and day in [from, to): the first and last login of the day, how many, and the
     * approximate time in session (the end of each session, else its last activity). Multi-tenant
     * : [organizationId] keeps only the sessions of that organization, and a session that only
     * changed of organization (method "switch") adds its time but is not a login.
     */
    async loginReport(from: Date, to: Date, userId: string | null, page: number, size: number,
                      organizationId: string | null = null): Promise<{ rows: LoginReportRow[]; total: number }> {
        const manager = await this.getEntityManager();
        // Fixed SQL of the code: the values always go as parameters
        let filter = userId ? "started_at >= ? AND started_at < ? AND user_id = ?" : "started_at >= ? AND started_at < ?";
        const params: unknown[] = userId ? [from, to, userId] : [from, to];
        if (organizationId) {
            filter += " AND organization_id = ?";
            params.push(organizationId);
        }
        const day = "DATE_FORMAT(started_at, '%Y-%m-%d')";
        const rows = await manager.query(`SELECT user_id, ${day} AS day, MIN(started_at) AS first_login, MAX(started_at) AS last_login,
            SUM(CASE WHEN method = 'switch' THEN 0 ELSE 1 END) AS logins, SUM(GREATEST(0, TIMESTAMPDIFF(SECOND, started_at, COALESCE(ended_at, LEAST(last_activity_at, expires_at))))) AS session_seconds
            FROM user_sessions WHERE ${filter} GROUP BY user_id, ${day} ORDER BY user_id, day LIMIT ? OFFSET ?`,
            [...params, size, (page - 1) * size]);
        const counted = await manager.query(
            `SELECT COUNT(*) AS n FROM (SELECT 1 AS one FROM user_sessions WHERE ${filter} GROUP BY user_id, ${day}) AS days`, params);
        return {
            rows: rows.map((row: any) => ({
                user_id: String(row.user_id), day: String(row.day), first_login: row.first_login, last_login: row.last_login,
                logins: Number(row.logins) || 0, session_seconds: Number(row.session_seconds) || 0,
            })),
            total: Number(counted?.[0]?.n) || 0,
        };
    }

    /** Deletes the sessions that started before [before] and are over (ended or expired). Returns how many. */
    async purgeOlderThan(before: Date, now: Date = new Date()): Promise<number> {
        const manager = await this.getEntityManager();
        let deleted = 0;
        for (let batch = 0; batch < 100; batch++) {
            const result = await manager.query(
                "DELETE FROM user_sessions WHERE started_at < ? AND (ended_at IS NOT NULL OR expires_at < ?) LIMIT 5000", [before, now]);
            const affected = Number(result?.affectedRows ?? 0);
            deleted += affected;
            if (affected < 5000) break;
        }
        return deleted;
    }
}
