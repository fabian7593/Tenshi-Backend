import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { User } from "@TenshiJS/entity/User";
import { SessionEndReason, SessionMethod, UserSession } from "@TenshiJS/entity/UserSession";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import DeviceInfo from "@TenshiJS/objects/DeviceInfo";
import { clientIpAddress } from "@TenshiJS/utils/trustedClientIp";
import { convertToSeconds, markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import UserSessionRepository, { LoginReportRow } from "@TenshiJS/builtin/auth/repositories/UserSessionRepository";

/*
    The sessions of the users. A login (password, social login, with or without 2FA)
    starts one; its id travels in the tokens (claim "sid"):

      - the refresh of the token checks that the session is still open (read from the database)
        and writes its last activity;
      - a logout ends it; logout_all, a password reset or a change of role end every session of
        the user; the user (GET/DELETE /me/sessions) or an administrator can end one or all;
      - an ended session stops its tokens at once in every process (tenshi/utils/nodeCacheUtils.ts,
        stamp "sessions").
*/

const cut = (value: unknown, max: number): string | null =>
    typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : null;

/** What the client says about itself (header device-info): its platform and environment. */
export function deviceOf(deviceInfo: DeviceInfo | null | undefined): string | null {
    if (!deviceInfo || typeof deviceInfo !== "object") return null;
    return cut([deviceInfo.platform, deviceInfo.environment].filter(part => typeof part === "string" && part !== "").join(" "), 200);
}

export class UserSessionService {

    constructor(private readonly sessions: UserSessionRepository = new UserSessionRepository()) {}

    /**
     * Starts the session of a login. Returns its id (the "sid" of the tokens). [organizationId] is
     * the organization of its tokens (multi-tenant, A2b; null in single mode).
     */
    async start(user: User, reqHandler: RequestHandler, method: SessionMethod, provider?: string, twoFactor: boolean = false,
                organizationId: string | null = null): Promise<string> {
        const req = reqHandler.getRequest();
        const now = new Date();
        const id = randomUUID();
        await this.sessions.add({
            id,
            user_id: String(user.id),
            method,
            organization_id: organizationId,
            provider: cut(provider, 30),
            two_factor: twoFactor,
            ip_address: cut(clientIpAddress(req), 45),
            user_agent: cut(req.headers?.["user-agent"], 500),
            device: deviceOf(reqHandler.getResponse().locals?.deviceInfo),
            started_at: now,
            last_activity_at: now,
            // A session never outlives its refresh token
            expires_at: new Date(now.getTime() + convertToSeconds(config.JWT.REFRESH_TOKEN.EXPIRE ?? "1d") * 1000),
            ended_at: null,
            end_reason: null,
            ended_by: null,
        });
        return id;
    }

    /** Whether the session is open, read from the database (never a cache: the refresh needs the truth). */
    isOpen(sessionId: string, userId: string): Promise<boolean> {
        return this.sessions.isOpen(sessionId, userId);
    }

    /** Writes the last activity of the session (the refresh of the token). */
    touch(sessionId: string): Promise<void> {
        return this.sessions.touch(sessionId);
    }

    /** Ends one session; its tokens stop at once in every process. Returns whether it was open. */
    async end(sessionId: string, reason: SessionEndReason, endedBy: string | null): Promise<boolean> {
        const ended = await this.sessions.endOne(sessionId, reason, endedBy);
        await markSessionsEnded([sessionId]);
        return ended;
    }

    /** Ends every open session of [userId]. Returns their ids. */
    async endAll(userId: string, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        const ids = await this.sessions.endAllOf(userId, reason, endedBy);
        await markSessionsEnded(ids);
        return ids;
    }

    /**
     * Multi-tenant: the session [previous] of [user] goes on in [organizationId] (null = none):
     * it ends ("organization_switched") and a new one starts there (method "switch", with the
     * provider and the second factor of the login). Runs inside the transaction in course; call
     * markSessionsEnded([previous.id]) after the commit. Returns the id of the new session.
     */
    async continueIn(previous: UserSession, user: User, reqHandler: RequestHandler, organizationId: string | null): Promise<string> {
        await this.sessions.endOne(previous.id, "organization_switched", String(user.id));
        return this.start(user, reqHandler, "switch", previous.provider ?? undefined, Boolean(Number(previous.two_factor)), organizationId);
    }

    /**
     * Multi-tenant: ends the open sessions in [organizationId] (of [userId] only, or of every
     * member when null): their tokens stop at once in every process. Runs inside the transaction in
     * course; returns the ids for markSessionsEnded() after the commit.
     */
    endInOrganization(organizationId: string, userId: string | null, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        return this.sessions.endAllInOrganization(organizationId, userId, reason, endedBy);
    }

    /** The session [sessionId] of [userId], or null. */
    get(userId: string, sessionId: string): Promise<UserSession | null> {
        return this.sessions.findOfUser(sessionId, userId);
    }

    /** The sessions of [userId], the newest first. */
    list(userId: string, page: number, size: number): Promise<{ rows: UserSession[]; total: number }> {
        return this.sessions.listOf(userId, page, size);
    }

    /** Logins by user and day in [from, to) (multi-tenant: of one organization when [organizationId] is given). */
    report(from: Date, to: Date, userId: string | null, page: number, size: number,
           organizationId: string | null = null): Promise<{ rows: LoginReportRow[]; total: number }> {
        return this.sessions.loginReport(from, to, userId, page, size, organizationId);
    }
}

/** The daily job: sessions over for more than SESSIONS.RETENTION_DAYS are deleted (0 keeps them). */
export async function purgeOldSessions(now: Date = new Date()): Promise<number> {
    const days = Number(config.SESSIONS?.RETENTION_DAYS ?? 0);
    if (!Number.isFinite(days) || days <= 0) return 0;
    return new UserSessionRepository().purgeOlderThan(new Date(now.getTime() - days * 24 * 60 * 60 * 1000), now);
}
