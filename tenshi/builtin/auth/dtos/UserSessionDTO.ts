import { UserSession } from "@TenshiJS/entity/UserSession";
import { deviceWords } from "@TenshiJS/utils/deviceWords";
import { plainIp } from "@TenshiJS/utils/httpUtils";
import { LoginReportRow } from "@TenshiJS/builtin/auth/repositories/UserSessionRepository";

/** Whether the session can still be used: not ended and its refresh token not expired. */
export function isSessionActive(session: UserSession, now: Date = new Date()): boolean {
    return session.ended_at === null && new Date(session.expires_at).getTime() > now.getTime();
}

/** A session as the API answers it. [currentSessionId] marks the session of the request. */
export function sessionToResponse(session: UserSession, currentSessionId: string | null = null): any {
    return {
        id: session.id,
        method: session.method,
        // Multi-tenant: the organization of its tokens
        organization_id: session.organization_id ?? null,
        provider: session.provider,
        two_factor: Boolean(Number(session.two_factor)),
        ip_address: session.ip_address === null ? null : plainIp(session.ip_address),
        user_agent: session.user_agent,
        device: session.device ?? deviceWords(session.user_agent),
        started_at: session.started_at,
        last_activity_at: session.last_activity_at,
        expires_at: session.expires_at,
        ended_at: session.ended_at,
        end_reason: session.end_reason,
        active: isSessionActive(session),
        current: currentSessionId !== null && session.id === currentSessionId,
    };
}

/** One row of GET /reports/logins. */
export function loginReportToResponse(row: LoginReportRow): any {
    return {
        user_id: row.user_id,
        day: row.day,
        first_login: row.first_login,
        last_login: row.last_login,
        logins: row.logins,
        approx_session_seconds: row.session_seconds,
    };
}
