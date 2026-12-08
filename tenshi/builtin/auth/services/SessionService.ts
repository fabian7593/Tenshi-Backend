import { config } from "@TenshiJS/index";
import { User } from "@TenshiJS/entity/User";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import JWTService from "@TenshiJS/helpers/JWT";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { ConstLogs, ConstStatusJson } from "@TenshiJS/consts/Const";
import { insertLogTracking } from "@TenshiJS/utils/logsUtils";
import { clientIpAddress } from "@TenshiJS/utils/trustedClientIp";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { LoginMethod } from "@TenshiJS/events/TenshiEvents";
import { AuthTicketRepository, AuthTicketKind } from "@TenshiJS/security/AuthTicketRepository";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserDTO from "@TenshiJS/builtin/user/dtos/UserDTO";
import { TwoFactorService } from "@TenshiJS/builtin/auth/services/TwoFactorService";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { SessionLimitError } from "@TenshiJS/builtin/auth/services/SessionLimit";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";
import { OrganizationClaim, organizationClaims } from "@TenshiJS/tenancy/TenantClaims";
import { loginOrganizationOf } from "@TenshiJS/tenancy/AgencyAccess";

/*
    The end of every login: password (/auth/login), social login (/auth/oauth/exchange) and the second
    step of 2FA (/auth/2fa/verify) all finish here, so the tokens are made in one place.

        const outcome = await sessions.continueLogin(user, reqHandler, "password");

     - 2FA on for the user          -> a challenge ("two_factor_required"): the tokens come from
                                       POST /auth/2fa/verify with the challenge and a code;
     - the role requires 2FA and the user has not set it up -> a challenge ("two_factor_setup_required")
                                       for POST /auth/2fa/enroll;
     - otherwise                    -> the tokens (issueSession).
*/

/**
 * The JWT claims of a user (A6: with its user name; with the id of its session; with its
 * active organization and its role there, multi-tenant).
 */
export function claimsOf(user: User, id: number | string = user.id, sessionId?: string,
                         organization: OrganizationClaim | null = null): JWTObject {
    const claims: JWTObject = { id, email: user.email, role: user.role_code, user_name: user.user_name ?? null };
    if (sessionId) claims.sid = sessionId;
    return { ...claims, ...organizationClaims(organization) };
}

/** What a login answers: the tokens, or the challenge of the second step. */
export type LoginOutcome =
    | { step: "done"; data: any }
    | { step: "two_factor"; data: { two_factor_required: true; challenge: string; expires_in: number } }
    | { step: "two_factor_setup"; data: { two_factor_setup_required: true; challenge: string; expires_in: number } };

/** What a 2FA challenge remembers about the first step of the login. */
export interface ChallengePayload {
    method: LoginMethod;
    provider?: string;
}

export class SessionService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly tickets: AuthTicketRepository = new AuthTicketRepository(),
                private readonly userSessions: UserSessionService = new UserSessionService()) {}

    /**
     * After the first factor (password or provider) was checked: the tokens, or a 2FA challenge.
     */
    async continueLogin(user: User, reqHandler: RequestHandler, method: LoginMethod, provider?: string): Promise<LoginOutcome> {
        const payload: ChallengePayload = { method, ...(provider ? { provider } : {}) };

        if (user.two_factor_enabled) {
            const challenge = await this.issueChallenge("two_factor_login", user, payload);
            return { step: "two_factor", data: { two_factor_required: true, ...challenge } };
        }
        if (TwoFactorService.requiredForRole(user.role_code)) {
            const challenge = await this.issueChallenge("two_factor_enroll", user, payload);
            return { step: "two_factor_setup", data: { two_factor_setup_required: true, ...challenge } };
        }
        return { step: "done", data: await this.issueSession(user, reqHandler, method, provider) };
    }

    private async issueChallenge(kind: AuthTicketKind, user: User, payload: ChallengePayload): Promise<{ challenge: string; expires_in: number }> {
        const ttl = Number(config.TWO_FACTOR.CHALLENGE_TTL_SECONDS) || 300;
        const ticket = await this.tickets.issue(kind, ttl, { userId: user.id, payload: payload as any });
        return { challenge: ticket.value, expires_in: ttl };
    }

    /**
     * The tokens of a complete login: the failed attempts start again, the last login is recorded,
     * a session starts (table user_sessions; its id goes in the tokens) and user.logged_in is
     * published (the audit writes it).
     */
    async issueSession(user: User, reqHandler: RequestHandler, method: LoginMethod, provider?: string, twoFactor: boolean = false): Promise<any> {
        // AUTH.SESSIONS: the sessions the policy closes (or the refusal, 409) come before anything of the login changes
        let closedByLimit: string[];
        try {
            closedByLimit = await this.userSessions.enforceLimit(String(user.id));
        } catch (error) {
            if (error instanceof SessionLimitError) {
                await eventBus.publish("user.login_failed", { userId: String(user.id), reason: "too_many_sessions", context: eventContextOf(reqHandler.getResponse(), user.id) });
            }
            throw error;
        }
        // Multi-tenant, the login enters the organization the user used last (if any), by a direct membership that counts: the hidden row of
        // a person of an agency is skipped. A client workspace is entered through the agency only by switching company, never at login.
        const organization = isMultiTenant() ? await loginOrganizationOf(String(user.id)) : null;
        // The "ui.*" permissions of the role (its effective role), with the names of the screens of 1.x
        const screens = await getPermissionService().screensOf(
            getPermissionService().rolesOf(claimsOf(user, user.id, undefined, organization))[0], organization?.id ?? null);

        await this.users.update(user.id, {
            fail_login_number: 0,
            locked_until: null,
            is_active_from_email: true,
            account_status: AccountStatusEnum.Active,
            last_login_at: new Date(),
            login_ip_address: clientIpAddress(reqHandler.getRequest()),
        }, false);

        const sessionId = await this.userSessions.start(user, reqHandler, method, provider, twoFactor, organization?.id ?? null);
        const claims = claimsOf(user, user.id, sessionId, organization);
        const accessToken = JWTService.generateToken(claims);
        const refreshToken = JWTService.generateRefreshToken(claims);
        // Only its hash is kept: rotation (JWT.REFRESH_TOKEN.ROTATE) compares it with the token that comes back
        await this.userSessions.recordRefreshToken(sessionId, refreshToken);

        // The sessions the limit closed: a security event each (the audit writes it)
        for (const closedId of closedByLimit) {
            await eventBus.publish("session.revoked", {
                userId: String(user.id), sessionId: closedId, reason: "session_limit", context: eventContextOf(reqHandler.getResponse(), user.id),
            });
        }

        // Never the token in the logs
        await insertLogTracking(reqHandler, `Last Login`, ConstStatusJson.SUCCESS, null, String(user.id), ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("user.logged_in", {
            userId: String(user.id), method, provider, twoFactor,
            context: eventContextOf(reqHandler.getResponse(), user.id),
        });

        return new UserDTO(reqHandler.getRequest()).tokenToResponse(accessToken, refreshToken, screens);
    }
}
