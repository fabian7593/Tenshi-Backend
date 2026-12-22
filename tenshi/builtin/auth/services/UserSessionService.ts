import { randomUUID } from "crypto";
import { config } from "@TenshiJS/index";
import { User } from "@TenshiJS/entity/User";
import { SessionEndReason, SessionMethod, UserSession } from "@TenshiJS/entity/UserSession";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import DeviceInfo from "@TenshiJS/objects/DeviceInfo";
import { clientIpAddress } from "@TenshiJS/utils/trustedClientIp";
import { deviceKeyOf, deviceWords } from "@TenshiJS/utils/deviceWords";
import { convertToSeconds, markSessionsEnded, tokenHash } from "@TenshiJS/utils/nodeCacheUtils";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { SecretBox } from "@TenshiJS/security/SecretBox";
import { ConstTemplate } from "@TenshiJS/consts/Const";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { SessionLimitError } from "@TenshiJS/builtin/auth/services/SessionLimit";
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

/** What a rotation of the refresh token answered (see UserSessionService.rotateRefreshToken). */
export type RotationOutcome =
    | { result: "rotated" }
    | { result: "grace"; successor: string }
    | { result: "reused" }
    | { result: "closed" };

export class UserSessionService {

    constructor(private readonly sessions: UserSessionRepository = new UserSessionRepository()) {}

    /**
     * Starts the session of a login. Returns its id (the "sid" of the tokens). [organizationId] is
     * the organization of its tokens (multi-tenant, A2b; null in single mode).
     */
    async start(user: User, reqHandler: RequestHandler, method: SessionMethod, provider?: string, twoFactor: boolean = false,
                organizationId: string | null = null, viaAgencyId: string | null = null): Promise<string> {
        const req = reqHandler.getRequest();
        const now = new Date();
        const id = randomUUID();
        const userAgent = cut(req.headers?.["user-agent"], 500);
        // What the client says about itself, else the browser and the system read from the user agent
        const device = deviceOf(reqHandler.getResponse().locals?.deviceInfo) ?? deviceWords(userAgent);
        // Read before the new session is written, or every device would look known
        const newDevice = config.EMAIL.NEW_DEVICE_ALERT === true && await this.isNewDevice(String(user.id), userAgent);
        await this.sessions.add({
            id,
            user_id: String(user.id),
            method,
            organization_id: organizationId,
            via_agency_id: viaAgencyId,
            provider: cut(provider, 30),
            two_factor: twoFactor,
            ip_address: cut(clientIpAddress(req), 45),
            user_agent: userAgent,
            device,
            started_at: now,
            last_activity_at: now,
            // A session never outlives its refresh token
            expires_at: new Date(now.getTime() + convertToSeconds(config.JWT.REFRESH_TOKEN.EXPIRE ?? "1d") * 1000),
            ended_at: null,
            end_reason: null,
            ended_by: null,
        });
        if (newDevice) {
            await sendAccountEmail(user, ConstTemplate.NEW_DEVICE_LOGIN_EMAIL, {
                device: (device ?? userAgent ?? "").slice(0, 120),
                when: now.toISOString().replace("T", " ").slice(0, 16) + " UTC",
            });
        }
        return id;
    }

    /**
     * EMAIL.NEW_DEVICE_ALERT: a login is from a new device when the user has had sessions before, none from the same
     * browser family and system (deviceKeyOf: versions do not count, a browser that updates is not new). The very first
     * login of an account never alerts (everything is new then).
     */
    private async isNewDevice(userId: string, userAgent: string | null): Promise<boolean> {
        if (userAgent === null) return false;
        await this.sessions.ready();
        const repository = this.sessions.getRepository();
        const before = await repository.count({ where: { user_id: userId } });
        if (before === 0) return false;
        const rows: Array<{ agent: string | null }> = await repository.createQueryBuilder("session")
            .select("DISTINCT session.user_agent", "agent")
            .where("session.user_id = :userId", { userId })
            .getRawMany();
        const key = deviceKeyOf(userAgent);
        return !rows.some(row => row.agent !== null && deviceKeyOf(row.agent) === key);
    }

    /**
     * The policy of AUTH.SESSIONS before a new session starts for [userId]: with MAX_PER_USER = 0 nothing happens; with N,
     * a user that already has N open sessions either loses the oldest ones ("close_oldest": 1 = a login closes the other
     * sessions) or is refused (SessionLimitError, "refuse_new"). Returns the ids it ended (their tokens stop at once in
     * every process). Two logins at the very same moment can both pass the check: the next login closes the extra one.
     */
    async enforceLimit(userId: string): Promise<string[]> {
        const { MAX_PER_USER: max, ON_LIMIT: onLimit } = config.AUTH.SESSIONS;
        if (!(max > 0)) return [];
        const open = await this.sessions.openIdsOf(userId);
        if (open.length < max) return [];
        if (onLimit === "refuse_new") throw new SessionLimitError();
        const toClose = open.slice(0, open.length - max + 1);
        await this.sessions.endMany(toClose, "session_limit", userId);
        await markSessionsEnded(toClose);
        return toClose;
    }
    /** Whether the session is open, read from the database (never a cache: the refresh needs the truth). */
    isOpen(sessionId: string, userId: string): Promise<boolean> {
        return this.sessions.isOpen(sessionId, userId);
    }

    /** Why the session ended, read from the database (null: it is open, or it has no reason). */
    endReasonOf(sessionId: string, userId: string): Promise<string | null> {
        return this.sessions.endReasonOf(sessionId, userId);
    }

    /** Remembers the hash (never the token) of the refresh token a session starts with. */
    recordRefreshToken(sessionId: string, refreshToken: string): Promise<void> {
        return this.sessions.setRefreshHash(sessionId, tokenHash(refreshToken));
    }

    /**
     * Rotation: [presented] (the refresh token received) must be the one the session holds. Then [replacement] takes
     * its place and the session lasts as long as the new token ("rotated"). The token that was replaced a moment ago
     * (JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS, default 10) answers "grace" with the SAME successor, so two refreshes at the
     * same moment both end with the same token; its successor is kept encrypted, never as text. Any other token is an
     * old one used again, or a session that holds no hash at all (it cannot be trusted): the session is closed and its tokens
     * stop everywhere ("reused"). A session that is not open
     * answers "closed". The row is locked, so two refreshes at the same time are done one after the other.
     */
    async rotateRefreshToken(sessionId: string, userId: string, presented: string, replacement: string): Promise<RotationOutcome> {
        const graceSeconds = Math.max(0, Number(config.JWT.REFRESH_TOKEN.REUSE_GRACE_SECONDS ?? 0));
        const box = new SecretBox(`${config.JWT.REFRESH_TOKEN.SECRET_KEY}:refresh-successor`);
        const context = `refresh:${sessionId}`;
        const outcome = await withTransaction(async (): Promise<RotationOutcome> => {
            const state = await this.sessions.lockRefreshState(sessionId, userId);
            if (state === null || !state.open) return { result: "closed" };
            const presentedHash = tokenHash(presented);
            // A session with no hash cannot tell which token is the right one: it is not valid, it is closed below
            if (state.hash !== null && state.hash === presentedHash) {
                const lifetimeMs = convertToSeconds(config.JWT.REFRESH_TOKEN.EXPIRE ?? "1d") * 1000;
                await this.sessions.rotate(sessionId, tokenHash(replacement), new Date(Date.now() + lifetimeMs),
                    graceSeconds > 0 ? state.hash : null, graceSeconds > 0 ? box.encrypt(Buffer.from(replacement, "utf8"), context) : null);
                return { result: "rotated" };
            }
            if (graceSeconds > 0 && state.previousHash === presentedHash && state.successor !== null && state.rotatedAt !== null &&
                Date.now() - state.rotatedAt.getTime() <= graceSeconds * 1000) {
                try {
                    return { result: "grace", successor: box.decrypt(state.successor, context).toString("utf8") };
                } catch {
                    // The key changed since: it counts as a reuse
                }
            }
            return { result: "reused" };
        });
        if (outcome.result === "reused") {
            await this.end(sessionId, "refresh_token_reused", null);
        }
        return outcome;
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
     * provider and the second factor of the login; method "support": a visit of the super admin to a company). Runs inside the transaction in course; call
     * markSessionsEnded([previous.id]) after the commit. [viaAgencyId]: the agency that let the person into a client workspace (kept on the session so a removal of that access ends exactly these sessions). Returns the id of the new session.
     */
    async continueIn(previous: UserSession, user: User, reqHandler: RequestHandler, organizationId: string | null,
                     method: SessionMethod = "switch", viaAgencyId: string | null = null): Promise<string> {
        await this.sessions.endOne(previous.id, "organization_switched", String(user.id));
        return this.start(user, reqHandler, method, previous.provider ?? undefined, Boolean(Number(previous.two_factor)), organizationId, viaAgencyId);
    }

    /**
     * Multi-tenant: ends the open sessions in [organizationId] (of [userId] only, or of every
     * member when null): their tokens stop at once in every process. Runs inside the transaction in
     * course; returns the ids for markSessionsEnded() after the commit.
     */
    endInOrganization(organizationId: string, userId: string | null, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        return this.sessions.endAllInOrganization(organizationId, userId, reason, endedBy);
    }

    /**
     * 2.1l.2: ends the sessions the team of the agency [agencyId] has inside its client workspaces (of [userId] and / or in [clientId]; null =
     * all), so a token that came through the agency stops at once when the access ends. Returns their ids (pass them to markSessionsEnded).
     */
    endAgencyAccess(agencyId: string, filter: { userId?: string | null; clientId?: string | null }, reason: SessionEndReason, endedBy: string | null): Promise<string[]> {
        return this.sessions.endAgencyAccess(agencyId, filter.userId ?? null, filter.clientId ?? null, reason, endedBy);
    }

    /** 2.1l.2: records the agency the session [sessionId] enters through now (null = directly), when it changed since the session began. */
    setViaAgency(sessionId: string, viaAgencyId: string | null): Promise<boolean> {
        return this.sessions.setViaAgency(sessionId, viaAgencyId);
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
