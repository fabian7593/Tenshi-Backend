import { createHash } from "crypto";
import { config } from "@TenshiJS/index";
import { ConstLogs, ConstStatusJson, ConstTemplate } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import JWTService from "@TenshiJS/helpers/JWT";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { getEmailTemplate } from "@TenshiJS/utils/htmlTemplateUtils";
import { sendTemplatedEmail } from "@TenshiJS/services/EmailServices/SendTemplatedEmail";
import { languagesOfHeader } from "@TenshiJS/i18n/Languages";
import { pickLanguage } from "@TenshiJS/i18n/PersonLanguage";
import { insertLogTracking } from "@TenshiJS/utils/logsUtils";
import { blockToken, closeSessionsSignedBefore, isSessionClosed, isTokenBlocked, normalizeToken } from "@TenshiJS/utils/nodeCacheUtils";
import { hashPassword, safeEqual, verifyPassword, verifyPasswordAgainstDummy } from "@TenshiJS/utils/encryptionUtils";
import { passwordMaxLength, normalizeEmail } from "@TenshiJS/helpers/CredentialRules";
import { PasswordPolicy, PasswordRule } from "@TenshiJS/security/PasswordPolicy";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { consumeNamedLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { LoginFailureReason } from "@TenshiJS/events/TenshiEvents";
import { organizationOfToken } from "@TenshiJS/tenancy/TenantClaims";
import { agencyEnabled, effectiveMembershipIn } from "@TenshiJS/tenancy/AgencyAccess";
import { isSuperAdminRole } from "@TenshiJS/rbac/SuperAdmin";
import { supportOfToken } from "@TenshiJS/tenancy/PlatformGuard";
import { supportAccessService } from "@TenshiJS/builtin/organization/services/SupportAccessService";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { AccountLock } from "@TenshiJS/builtin/auth/services/AccountLock";
import { LoginOutcome, SessionService, claimsOf } from "@TenshiJS/builtin/auth/services/SessionService";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import ConsentRepository, { ConsentInput } from "@TenshiJS/builtin/privacy/repositories/ConsentRepository";
import { parseConsentList } from "@TenshiJS/builtin/privacy/validations/ConsentValidations";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { newsConsent } from "@TenshiJS/privacy/NewsConsent";
import { RequiredConsent, missingFromBody } from "@TenshiJS/privacy/RequiredConsents";
import { PlanIntentService } from "@TenshiJS/billing/PlanIntent";
import { isModuleActive } from "@TenshiJS/modules/ModuleRegistry";

/*
    The rules of the account routes of the auth module (AuthController only reads the request and
    answers): register, login, logout, refresh, activation link, recover user, forgot and reset password.

    Security notes (see README, Security):
     - never log tokens, password hashes or whole user objects;
     - login, forgot password and recover user answer the same way whether the account exists
       or not (no user enumeration), and an unknown account costs the same time as a wrong password;
     - activation, recover and reset links expire and work once;
     - the refresh token travels in the body (POST /auth/refresh_token), not in the URL;
     - a login with 2FA on answers a challenge instead of the tokens (see SessionService).

    A refusal is an AuthRuleError; AUTH_RULES (utils/AuthErrorRules.ts) gives each code its answer.

    Events (tenshi/events): user.registered, consent.granted, user.logged_in (SessionService),
    user.login_failed, user.logged_out, session.revoked and user.password_changed.
*/

export type AuthRuleCode =
    | "support_visit_ended"   // the refresh token is of a support visit that ended (by its time, by hand, or the company was suspended or closed)
    | "organization_suspended" // the refresh token is of a session that ended because the platform suspended its company
    | "organization_closed"    // the refresh token is of a session that ended because its company was closed
    | "workspace_paused"       // 2.1p: the refresh token is of a session that ended because its client workspace was paused
    | "required_fields"        // the body misses what the route needs
    | "consent_type_unknown"   // a consent of the register body is of an unknown type
    | "invalid_news_emails"    // news_emails of the register body is not true or false
    | "consents_required"      // the register body lacks a consent of PRIVACY.REQUIRED_CONSENTS at its current version
    | "role_not_public"        // the role of the register body is not open for registration
    | "invalid_credentials"    // unknown account or wrong password (the same answer for both)
    | "account_locked"         // too many failed logins (SERVER.FAIL_LOGIN_MAX_NUMBER); said only with the right password
    | "account_not_confirmed"  // the right password, but the email was not confirmed yet
    | "account_suspended"      // the right password, but the account is suspended
    | "rate_limited"           // too many requests of a kind that counts them (resend confirmation)
    | "registration_disabled"  // AUTH.REGISTRATION_ENABLED is false
    | "invalid_token"          // a token or a link that is not valid (any more)
    | "password_policy";       // the new password does not follow the password policy (AUTH.PASSWORD_POLICY)

export class AuthRuleError extends RuleError<AuthRuleCode> {
    /**
     * [retryAfterSeconds]: the seconds until a locked account opens by itself (the Retry-After header), or null.
     * [passwordRules]: the rules a refused password failed (code password_policy).
     * [missingConsents]: the required consents a registration lacks (code consents_required; the answer's data.missing).
     */
    constructor(code: AuthRuleCode, message: string, public readonly retryAfterSeconds: number | null = null,
                public readonly passwordRules: PasswordRule[] | null = null,
                public readonly missingConsents: RequiredConsent[] | null = null) {
        super(code, message);
    }
}

/** What a refresh answers: the new access token, and a new refresh token when JWT.REFRESH_TOKEN.ROTATE is on. */
export interface RefreshResult {
    accessToken: string;
    refreshToken: string | null;
}

/** A registration that passed its checks: what to save, or that the email already has an account. */
export type CheckedRegistration =
    | { existing: true; email: string }
    | { existing: false; userBody: any; consents: ConsentInput[]; planIntent: unknown };

/** The checks of POST /auth/login: an email or a user name, and a password. */
export interface LoginCredentials {
    email?: unknown;
    user_name?: unknown;
    password?: unknown;
}

/** Only the platform opens these again: no link of an email does. */
const isShut = (user: Pick<User, "account_status">): boolean =>
    user.account_status === AccountStatusEnum.Suspended || user.account_status === AccountStatusEnum.Closed;

export class AuthService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly userSessions: UserSessionService = new UserSessionService(),
                private readonly sessions: SessionService = new SessionService(users, undefined, userSessions),
                private readonly accountLock: AccountLock = new AccountLock(users)) {}

    //*************************************** */
    //   Register
    //*************************************** */

    /**
     * The checks of a registration before anything is saved: the consents, the password hash, the role
     * (the default role when the body has none; it must be public) and whether the email has an account.
     * When it has one, its owner gets a notice and the answer is the same as for a new account.
     * [rawPlanIntent] is the optional plan the visitor chose ({ plan_code, price_id? }); it is only carried here, saveRegistration keeps it.
     * [rawNews] is the optional answer about the news (news_emails): true gives their consent, false leaves the account unsubscribed and
     * without it nobody is subscribed when the application asks for the consent (Newsletter.ts).
     */
    async checkRegistration(reqHandler: RequestHandler, userBody: any, rawConsents: unknown, rawPlanIntent: unknown = undefined,
        rawNews: unknown = undefined): Promise<CheckedRegistration> {
        // Registration closed (AUTH.REGISTRATION_ENABLED = false): the first answer, before any work
        if (config.AUTH.REGISTRATION_ENABLED === false) {
            throw new AuthRuleError("registration_disabled", "Registration is closed");
        }
        // The consents are checked before any work (an unknown type is the client's mistake)
        const consents: ConsentInput[] | null = parseConsentList(rawConsents);
        if (consents === null) {
            throw new AuthRuleError("consent_type_unknown", "A consent of the body has an unknown type");
        }
        // The news: the yes is one more consent (the version is the one of this server), the no is the state of the address
        if (rawNews !== undefined && typeof rawNews !== "boolean") {
            throw new AuthRuleError("invalid_news_emails", "news_emails must be true or false").withFields(fieldError("news_emails", "invalid"));
        }
        const news = newsConsent();
        if (rawNews === true && news !== null && !consents.some(item => item.type === news.type)) consents.push(news);
        userBody.email_status = rawNews === false ? "unsubscribed" : "ok";
        // The consents the project requires (PRIVACY.REQUIRED_CONSENTS), each at the version in force
        const missing = missingFromBody(config.PRIVACY.REQUIRED_CONSENTS, consents);
        if (missing.length > 0) {
            throw new AuthRuleError("consents_required", "The registration must accept the required consents at their current version", null, null, missing);
        }

        // Password encryption (also for an existing email: the same work, the same time)
        userBody.password = await hashPassword(userBody.password);

        // Without a role in the body, the default role of the database (the client role at first)
        const permissions = getPermissionService();
        if (userBody.role_code === undefined || userBody.role_code === null || userBody.role_code === '') {
            userBody.role_code = (await permissions.defaultRole())?.code ?? null;
        }
        // The role exists but is not for registration: 403
        const role = await permissions.roleOf(userBody.role_code);
        if (role == null || role.isPublic == false) {
            throw new AuthRuleError("role_not_public", "This role is not open for registration");
        }

        const existing = await this.accountWithEmail(userBody.email);
        if (existing !== null) {
            return { existing: true, email: await this.noticeExistingEmail(reqHandler, existing, userBody.email) };
        }
        return { existing: false, userBody, consents, planIntent: rawPlanIntent };
    }

    /**
     * Saves a checked registration: the account (pending until the emailed link activates it) and its
     * consents in one transaction, then the email with the link and the events. Answers the email only.
     */
    async saveRegistration(reqHandler: RequestHandler, registration: { userBody: any; consents: ConsentInput[]; planIntent?: unknown }): Promise<{ email: string }> {
        const { userBody, consents } = registration;

        // A new account is never active from the body: it is activated with the emailed link
        // (unless AUTH.REQUIRE_EMAIL_CONFIRMATION is false: then it is active at once and no link is sent)
        const needsConfirmation = config.AUTH.REQUIRE_EMAIL_CONFIRMATION !== false;
        userBody.is_active_from_email = !needsConfirmation;
        userBody.account_status = needsConfirmation ? AccountStatusEnum.Pending : AccountStatusEnum.Active;
        userBody.fail_login_number = 0;
        userBody.has_password = true;

        const registerToken = JWTService.generateRegisterToken({
            id: 0,
            email: userBody.email,
            role: userBody.role_code,
            user_name: userBody.user_name ?? null
        });
        userBody.active_register_token = needsConfirmation ? registerToken : null;
        // The language of the person: the one the browser sent when it registered, else its Accept-Language, else the default one
        userBody.language = pickLanguage(userBody.language, ...languagesOfHeader(reqHandler.getRequest().headers?.["accept-language"]));

        try {
            const ipAddress = reqHandler.getResponse().locals.ipAddress ?? null;
            const user: User = await withTransaction(async (manager) => {
                const created = await this.users.withManager(manager).add(userBody);
                const consentRepository = new ConsentRepository().withManager(manager);
                for (const consent of consents) {
                    await consentRepository.grant(String(created.id), consent, ipAddress);
                }
                return created;
            });

            // Only the id: never the user object (password hash, register token)
            await insertLogTracking(reqHandler, `Register User`, ConstStatusJson.SUCCESS, null, user.id, ConstLogs.LOGIN_TRACKING);

            if (needsConfirmation) {
                await this.sendTemplateEmail(user, ConstTemplate.REGISTER_EMAIL, {
                    userName: user.first_name + " " + user.last_name,
                    token: registerToken
                });
            }

            // After the commit: the subscribers (welcome notification, audit) never see a rolled back account
            const context = eventContextOf(reqHandler.getResponse(), user.id);
            await eventBus.publish("user.registered", { userId: String(user.id), email: user.email, method: "password", context });
            for (const consent of consents) {
                await eventBus.publish("consent.granted", { userId: String(user.id), type: consent.type, version: consent.version, context });
            }
            await this.rememberPlanIntent(reqHandler, String(user.id), registration.planIntent);
            // Only the email: the same answer as for an email that already has an account
            return { email: user.email };
        } catch (error) {
            // Two registrations of the same email at once: the second one gets the same answer
            const existing = await this.accountWithEmail(userBody.email).catch(() => null);
            if (existing !== null) {
                return { email: await this.noticeExistingEmail(reqHandler, existing, userBody.email) };
            }
            throw error;
        }
    }

    /**
     * Keeps the plan the visitor chose ({ plan_code, price_id? } of the register body) for the account that was just made. It never
     * fails the registration: without the module billing, or with a choice that is not valid, nothing is saved and the log says why
     * (the visitor is told nothing).
     */
    private async rememberPlanIntent(reqHandler: RequestHandler, userId: string, rawPlanIntent: unknown): Promise<void> {
        if (rawPlanIntent === undefined || rawPlanIntent === null) return;
        try {
            if (!isModuleActive("billing")) {
                await insertLogTracking(reqHandler, "Register: plan_intent ignored (the module billing is off)", ConstStatusJson.SUCCESS, null, userId, ConstLogs.LOGIN_TRACKING);
                return;
            }
            const outcome = await new PlanIntentService().saveAtRegistration(userId, rawPlanIntent);
            if (outcome.kind === "ignored") {
                const why = outcome.errors.map(error => `${error.field}: ${error.code}`).join(", ");
                await insertLogTracking(reqHandler, `Register: plan_intent ignored (${why})`, ConstStatusJson.SUCCESS, null, userId, ConstLogs.LOGIN_TRACKING);
            }
        } catch (error) {
            await insertLogTracking(reqHandler, "Register: plan_intent could not be saved", ConstStatusJson.ERROR, null, userId, ConstLogs.LOGIN_TRACKING);
        }
    }

    //*************************************** */
    //   Login, logout and tokens
    //*************************************** */

    /**
     * A login with a password: the tokens, or the 2FA challenge when the account has 2FA on
     * (SessionService.continueLogin). Throws AuthRuleError when the login is refused.
     */
    async login(reqHandler: RequestHandler, credentials: LoginCredentials): Promise<LoginOutcome> {
        const password = credentials.password;
        if (typeof credentials.email !== 'string' && typeof credentials.user_name !== 'string') {
            throw new AuthRuleError("required_fields", "An email or a user name, and a password, are required").withFields(fieldError("email", "required"));
        }
        if (typeof password !== 'string' || password === '') {
            throw new AuthRuleError("required_fields", "An email or a user name, and a password, are required").withFields(fieldError("password", "required"));
        }
        // The login does not check the complexity (an account of before a change of the rule must log in, and
        // the error would tell the rule), only the maximum: a longer password is a wrong password
        const maxLength = passwordMaxLength(config);
        if (Array.from(password).length > maxLength) {
            await verifyPasswordAgainstDummy(password.slice(0, maxLength));
            await insertLogTracking(reqHandler, `Login failed: password too long`, ConstStatusJson.UNAUTHORIZED, null, null, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, null, "wrong_password");
            throw new AuthRuleError("invalid_credentials", "Wrong email or password");
        }

        // Any account that is not deleted: why a right password cannot enter is told only after the password is checked
        const user = await this.users.getUserByEmail(credentials as any, false);
        if (user == null || user.account_status === AccountStatusEnum.Closed) {
            // Same time and same answer as a wrong password: nobody learns which accounts exist
            await verifyPasswordAgainstDummy(password);
            await insertLogTracking(reqHandler, `Login failed: unknown account`, ConstStatusJson.UNAUTHORIZED, null, null, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, null, "unknown_account");
            throw new AuthRuleError("invalid_credentials", "Wrong email or password");
        }

        // Account lock after FAIL_LOGIN_MAX_NUMBER wrong passwords (or 2FA codes): it unlocks by itself
        // after SERVER.FAIL_LOGIN_LOCK_MINUTES (0 = only the recover_user link unlocks it)
        const lock = await this.accountLock.check(user);
        const passwordOk = await verifyPassword(password, user.password);

        if (lock.locked) {
            // A wrong password gets the generic answer: "locked" is said only to who knows the password
            if (!passwordOk) {
                await insertLogTracking(reqHandler, `Login refused: account locked`, ConstStatusJson.UNAUTHORIZED, null, user.id, ConstLogs.LOGIN_TRACKING);
                await this.loginFailed(reqHandler, String(user.id), "wrong_password");
                throw new AuthRuleError("invalid_credentials", "Wrong email or password");
            }
            await insertLogTracking(reqHandler, `Login refused: account locked`, ConstStatusJson.UNAUTHORIZED, null, user.id, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, String(user.id), "account_locked");
            throw new AuthRuleError("account_locked", "The account is locked", lock.retryAfterSeconds);
        }

        if (!passwordOk) {
            await this.accountLock.registerFailure(String(user.id));
            await insertLogTracking(reqHandler, `Incorrect Password Login`, ConstStatusJson.UNAUTHORIZED, null, user.id, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, String(user.id), "wrong_password");
            // The same answer as an unknown account
            throw new AuthRuleError("invalid_credentials", "Wrong email or password");
        }

        // The password is right: now the account may say why it cannot enter (an attacker never gets here)
        if (user.account_status === AccountStatusEnum.Suspended) {
            await insertLogTracking(reqHandler, `Login refused: account suspended`, ConstStatusJson.FORBIDDEN, null, user.id, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, String(user.id), "account_suspended");
            throw new AuthRuleError("account_suspended", "The account is suspended");
        }
        if (user.account_status !== AccountStatusEnum.Active || !user.is_active_from_email) {
            await insertLogTracking(reqHandler, `Login refused: account not confirmed`, ConstStatusJson.FORBIDDEN, null, user.id, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, String(user.id), "account_not_confirmed");
            throw new AuthRuleError("account_not_confirmed", "The account is not confirmed yet");
        }
        // The tokens, or the challenge of the second step (2FA)
        return this.sessions.continueLogin(user, reqHandler, "password");
    }

    /**
     * Logout: the access token [authorization] (the Authorization header) is blocked until it expires,
     * the refresh token of the body too (same user only), and the session of the token ends.
     */
    async logout(reqHandler: RequestHandler, authorization: unknown, jwtData: JWTObject | null, refreshToken: unknown): Promise<void> {
        if (typeof authorization !== 'string' || jwtData == null) {
            throw new AuthRuleError("invalid_token", "The request has no valid token");
        }
        await this.blockSessionTokens(authorization, jwtData, refreshToken);
        // The session of the token ends too (its refresh token stops with it)
        const sessionId = typeof jwtData.sid === 'string' ? jwtData.sid : null;
        if (sessionId !== null) {
            await this.userSessions.end(sessionId, "logout", String(jwtData.id));
        }
        await insertLogTracking(reqHandler, `Logout`, ConstStatusJson.SUCCESS, null, String(jwtData.id), ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("user.logged_out", { userId: String(jwtData.id), sessionId, context: eventContextOf(reqHandler.getResponse()) });
    }

    /**
     * Closes every session of the account (POST /auth/logout_all): every access and refresh token
     * signed until now stops working, in every process of the cluster.
     */
    async logoutAll(reqHandler: RequestHandler, authorization: unknown, jwtData: JWTObject | null, refreshToken: unknown): Promise<void> {
        if (typeof authorization !== 'string' || jwtData == null) {
            throw new AuthRuleError("invalid_token", "The request has no valid token");
        }
        await closeSessionsSignedBefore(jwtData.id, Math.floor(Date.now() / 1000));
        // The tokens of this request too, even if they were signed in this same second
        await this.blockSessionTokens(authorization, jwtData, refreshToken);
        await this.userSessions.endAll(String(jwtData.id), "logout_all", String(jwtData.id));

        await insertLogTracking(reqHandler, `Logout of every session`, ConstStatusJson.SUCCESS, null, String(jwtData.id), ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("session.revoked", {
            userId: String(jwtData.id), sessionId: null, reason: "logout_all", context: eventContextOf(reqHandler.getResponse()),
        });
    }

    /**
     * A new access token for [rawToken] (a refresh token). The account must still be active and the
     * session of the token still open; the new token has the role the user has now in the database.
     *
     * With JWT.REFRESH_TOKEN.ROTATE on, a new refresh token comes too and the old one stops working; an old
     * one used again closes the whole session (event session.revoked, reason refresh_token_reused).
     * [reqHandler] gives the event its IP and request id.
     */
    async refresh(rawToken: unknown, reqHandler: RequestHandler | null = null): Promise<RefreshResult> {
        if (typeof rawToken !== 'string' || rawToken.trim() === '') {
            throw new AuthRuleError("required_fields", "The refresh token is required").withFields(fieldError("refresh_token", "required"));
        }
        const refreshToken = normalizeToken(rawToken);
        const verify = JWTService.verifyRefreshToken(refreshToken);
        if (verify === null || await isTokenBlocked(refreshToken)) {
            throw new AuthRuleError("invalid_token", "The refresh token is not valid");
        }

        // The account must still exist and be active; its current role is used
        const user: User | null = await this.users.findById(verify.id, true);
        if (user === null || user === undefined ||
            user.account_status !== AccountStatusEnum.Active || user.is_active_from_email == false) {
            throw new AuthRuleError("invalid_token", "The account of the refresh token is not active");
        }

        // Signed before the sessions of the account were closed (logout_all, password reset): read
        // from the row just loaded, so another process's close is seen at once
        const issuedAt = (verify as any).iat;
        if ((typeof issuedAt === 'number' && user.sessions_valid_after && issuedAt < user.sessions_valid_after) ||
            await isSessionClosed(user.id, issuedAt)) {
            throw new AuthRuleError("invalid_token", "The sessions of the refresh token were closed");
        }

        // The session of the token must still be open (read from the database, never a cache);
        // the refresh writes its last activity. A token of before 2.0 has no session
        const sessionId = typeof verify.sid === 'string' && verify.sid !== '' ? verify.sid : undefined;
        // The new access token keeps the organization of its session (multi-tenant)
        // The company of the token is resolved again: a membership (or an agency access) that ended since the token was made gives no new
        // token, and a role that changed is the current one. A super admin keeps theirs (they enter companies without a membership).
        let organization = organizationOfToken(verify);
        if (organization !== null && !isSuperAdminRole(user.role_code)) {
            const current = await effectiveMembershipIn(String(user.id), organization.id);
            if (current === null) {
                // A session the platform ended (the company was suspended or closed) says why, as ever; any other loss of access is invalid_token
                if (sessionId !== undefined && !(await this.userSessions.isOpen(sessionId, String(user.id)))) throw await this.closedSessionError(sessionId, String(user.id));
                throw new AuthRuleError("invalid_token", "You no longer have access to the organization of this session: log in again");
            }
            organization = { id: organization.id, roleCode: current.roleCode };
            // The way in may have changed since the session began (a person who entered directly and later joined the agency, or the
            // other way round): the session is updated, so a later revocation of the agency access finds it (ends it)
            if (sessionId !== undefined && agencyEnabled()) await this.userSessions.setViaAgency(sessionId, current.viaAgency?.agencyId ?? null);
        }
        const claims: JWTObject = claimsOf(user, user.id, sessionId, organization);
        // A support visit keeps its claim, and ends at its time: the refresh after it is refused
        const support = supportOfToken(verify);
        if (support !== null) {
            if (await supportAccessService().openVisit(support) === null) {
                throw new AuthRuleError("support_visit_ended", "The support visit ended");
            }
            claims.sup = support;
        }

        if (sessionId !== undefined && config.JWT.REFRESH_TOKEN.ROTATE === true) {
            // Rotation: the new refresh token takes the place of this one in one locked step
            const replacement = JWTService.generateRefreshToken(claims);
            const outcome = await this.userSessions.rotateRefreshToken(sessionId, String(user.id), refreshToken, replacement);
            if (outcome.result === "grace") {
                // A second refresh of the same token at the same moment: the same successor, a new access token
                return { accessToken: JWTService.generateToken(claims), refreshToken: outcome.successor };
            }
            if (outcome.result === "reused") {
                await eventBus.publish("session.revoked", {
                    userId: String(user.id), sessionId, reason: "refresh_token_reused",
                    context: eventContextOf(reqHandler?.getResponse(), user.id),
                });
                throw new AuthRuleError("invalid_token", "The refresh token was already used: the session was closed");
            }
            if (outcome.result === "closed") {
                throw await this.closedSessionError(sessionId, String(user.id));
            }
            return { accessToken: JWTService.generateToken(claims), refreshToken: replacement };
        }

        if (sessionId !== undefined) {
            if (!(await this.userSessions.isOpen(sessionId, String(user.id)))) {
                throw await this.closedSessionError(sessionId, String(user.id));
            }
            await this.userSessions.touch(sessionId);
        }
        return { accessToken: JWTService.generateToken(claims), refreshToken: null };
    }

    /**
     * The refusal of a refresh whose session is closed. A person whose session ended because the platform suspended the company (or
     * the company closed) is told so (organization_suspended, organization_closed); any other closed session stays invalid_token.
     * The refresh token was verified before, so this tells nothing to a stranger.
     */
    private async closedSessionError(sessionId: string, userId: string): Promise<AuthRuleError> {
        const reason = await this.userSessions.endReasonOf(sessionId, userId);
        if (reason === "organization_suspended") return new AuthRuleError("organization_suspended", "The organization of the session is suspended");
        if (reason === "organization_closed") return new AuthRuleError("organization_closed", "The organization of the session is closed");
        if (reason === "workspace_paused") return new AuthRuleError("workspace_paused", "The client workspace of the session is paused");
        return new AuthRuleError("invalid_token", "The session of the refresh token is closed");
    }

    //*************************************** */
    //   Links of the emails
    //*************************************** */

    /** Activates the account of [rawToken] (the link of the register and of the recover user email): it works once. */
    async activate(rawToken: string): Promise<User> {
        const registerToken = normalizeToken(rawToken);
        const verify = JWTService.verifyRegisterToken(registerToken);
        if (verify === null) {
            throw new AuthRuleError("invalid_token", "The activation link is not valid");
        }
        const user = await this.users.getUserByEmailParam(verify.email);
        // The link works once: it must be the last one sent to this account
        if (user == undefined || user == null || !safeEqual(user.active_register_token, registerToken)) {
            throw new AuthRuleError("invalid_token", "The activation link is not valid any more");
        }
        // 3.1.27: an account an admin suspended, or a closed one, is never opened with a link, not even one from before
        if (isShut(user)) {
            throw new AuthRuleError("invalid_token", "The activation link cannot open a suspended or closed account");
        }
        await this.users.update(user.id, {
            is_active_from_email: true,
            account_status: AccountStatusEnum.Active,
            fail_login_number: 0,
            locked_until: null,
            verified_at: new Date(),
            active_register_token: null
        }, false);
        // EMAIL.WELCOME_EMAIL (off by default): the welcome after the first confirmation
        if (config.EMAIL.WELCOME_EMAIL === true && !user.is_active_from_email) {
            await this.sendTemplateEmail(user, ConstTemplate.WELCOME_EMAIL, { userName: user.first_name + " " + user.last_name });
        }
        return user;
    }

    /** The HTML page that says the account of [user] is active (answered while SERVER.IS_DEBUGGING). */
    activationPage(user: User): string {
        return getEmailTemplate(ConstTemplate.ACTIVE_ACCOUNT_PAGE, user.language, {
            userName: user.first_name + " " + user.last_name,
            loginUrl: config.COMPANY.LOGIN_URL
        });
    }

    /** Sends a new activation link to the account of [email], when there is one that is not suspended nor closed (the caller answers the same either way). */
    async recoverAccount(reqHandler: RequestHandler, email: unknown): Promise<void> {
        if (typeof email !== 'string') {
            throw new AuthRuleError("required_fields", "The email is required").withFields(fieldError("email", "required"));
        }
        const user = await this.users.getUserByEmailParam(normalizeEmail(email));
        if (user == undefined || user == null || isShut(user)) return;

        const recoverEmailToken = JWTService.generateRegisterToken(claimsOf(user, 0));
        // The new link replaces the old ones (single use, see activate)
        await this.users.update(user.id, { active_register_token: recoverEmailToken }, false);
        await this.sendTemplateEmail(user, ConstTemplate.RECOVER_USER_EMAIL, {
            userName: user.first_name + " " + user.last_name,
            token: recoverEmailToken
        });
        await insertLogTracking(reqHandler, `Recover User`, ConstStatusJson.SUCCESS, null, user.id.toString(), ConstLogs.LOGIN_TRACKING);
    }

    /**
     * POST /auth/resend_confirmation: a new confirmation link for an account that is still pending. The caller
     * answers the same 200 whether the account exists, is confirmed or was not sent anything. Counted per email
     * (silently: over the limit nothing is sent) and per client IP (rate_limited, 429).
     */
    async resendConfirmation(reqHandler: RequestHandler, email: unknown, clientIp: string): Promise<void> {
        if (typeof email !== 'string' || email.trim() === '') {
            throw new AuthRuleError("required_fields", "The email is required").withFields(fieldError("email", "required"));
        }
        const limits = config.AUTH.RESEND_CONFIRMATION;
        const wait = await consumeNamedLimit("resend_confirmation_ip", clientIp, limits.MAX_PER_IP, limits.WINDOW_SECONDS);
        if (wait !== null) {
            throw new AuthRuleError("rate_limited", "Too many requests", wait);
        }
        const normalized = normalizeEmail(email);
        // Only a hash of the email goes to the counters
        const emailKey = createHash("sha256").update(normalized).digest("hex");
        if (await consumeNamedLimit("resend_confirmation_email", emailKey, limits.MAX_PER_EMAIL, limits.WINDOW_SECONDS) !== null) {
            return;
        }

        const user = await this.users.getUserByEmailParam(normalized);
        if (user == null || user.account_status !== AccountStatusEnum.Pending || user.is_active_from_email) return;

        const registerToken = JWTService.generateRegisterToken(claimsOf(user, 0));
        // The new link replaces the old ones (single use, see activate)
        await this.users.update(user.id, { active_register_token: registerToken }, false);
        await this.sendTemplateEmail(user, ConstTemplate.REGISTER_EMAIL, {
            userName: user.first_name + " " + user.last_name,
            token: registerToken
        });
        await insertLogTracking(reqHandler, `Resend confirmation`, ConstStatusJson.SUCCESS, null, String(user.id), ConstLogs.LOGIN_TRACKING);
    }
    /** Sends the reset password link to the account of [email], when there is one (the caller answers the same either way). */
    async forgotPassword(reqHandler: RequestHandler, email: unknown): Promise<void> {
        if (typeof email !== 'string') {
            throw new AuthRuleError("required_fields", "The email is required").withFields(fieldError("email", "required"));
        }
        const user = await this.users.getUserByEmailParam(normalizeEmail(email));
        if (user == undefined || user == null) return;

        const forgotUserPasswordToken = JWTService.generateForgotPasswordToken(user.email);
        // Stored so the link works once (see resetPassword)
        await this.users.update(user.id, { forgot_password_token: forgotUserPasswordToken }, false);
        await this.sendTemplateEmail(user, ConstTemplate.FORGOT_PASSWORD_EMAIL, {
            userName: user.first_name + " " + user.last_name,
            token: forgotUserPasswordToken
        });
        await insertLogTracking(reqHandler, `Forgot passsword`, ConstStatusJson.SUCCESS, null, user.id.toString(), ConstLogs.LOGIN_TRACKING);
    }

    /** The page of the front end that sets a new password, when [rawToken] is the last valid forgot password token. */
    async resetPageUrl(rawToken: string): Promise<string> {
        await this.userOfForgotToken(rawToken);
        return config.COMPANY.FRONT_END_HOST + config.COMPANY.RESET_PASSWORD_URL + encodeURIComponent(rawToken);
    }

    /**
     * The checks of a password reset: [rawToken] must be the last valid forgot password token and
     * [password] must follow the password policy (AUTH.PASSWORD_POLICY), also with the email and the name of the user.
     */
    async checkPasswordReset(rawToken: string, password: unknown): Promise<User> {
        const user = await this.userOfForgotToken(rawToken);
        const rules = await PasswordPolicy.check(password, { email: user.email, firstName: user.first_name, lastName: user.last_name });
        if (rules.length > 0) {
            // The text of the failed rules is the answer (it says what the password needs)
            throw new AuthRuleError("password_policy", PasswordPolicy.messageOfAll(rules), null, rules);
        }
        return user;
    }

    /**
     * Sets the new password of [user] (checked by checkPasswordReset): the link stops working, the
     * account unlocks and the sessions signed before the reset are closed. An account of a social
     * login gets a password this way (has_password).
     */
    async resetPassword(reqHandler: RequestHandler, user: User, password: string): Promise<void> {
        await this.users.update(user.id, {
            password: await hashPassword(password),
            has_password: true,
            forgot_password_token: null,
            fail_login_number: 0,
            locked_until: null,
            // The link was only in the mailbox: whoever opened it proved the address (an account an admin created proves it here)
            ...(user.verified_at === null || user.verified_at === undefined ? { verified_at: new Date() } : {})
        }, false);

        // Tokens signed before this second stop working, in every process (JWT.REVOCATION_STORE)
        await closeSessionsSignedBefore(user.id, Math.floor(Date.now() / 1000));
        await this.userSessions.endAll(String(user.id), "password_reset", null);

        await insertLogTracking(reqHandler, `Reset password`, ConstStatusJson.SUCCESS, null, user.id.toString(), ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("user.password_changed", {
            userId: String(user.id), via: "reset", context: eventContextOf(reqHandler.getResponse(), user.id),
        });
        // Who can open the mailbox can do this: its owner is told (the email says what to do if it was somebody else)
        await sendAccountEmail(user, ConstTemplate.PASSWORD_CHANGED_EMAIL);
    }

    //*************************************** */
    //   Helpers
    //*************************************** */

    /** The user of a forgot password token, when the token is valid and is the last one sent. */
    private async userOfForgotToken(rawToken: unknown): Promise<User> {
        const forgotPassToken = normalizeToken(String(rawToken ?? ''));
        const verify = JWTService.verifyForgotPasswordToken(forgotPassToken);
        if (verify === null || typeof verify.email !== 'string') {
            throw new AuthRuleError("invalid_token", "The reset password link is not valid");
        }
        const user = await this.users.getUserByEmailParam(verify.email);
        if (user === null || user === undefined || !safeEqual(user.forgot_password_token, forgotPassToken)) {
            throw new AuthRuleError("invalid_token", "The reset password link is not valid any more");
        }
        return user;
    }

    /** Blocks the access token of the request and [refreshToken] when it is of the same user. */
    private async blockSessionTokens(authorization: string, jwtData: JWTObject, refreshToken: unknown): Promise<void> {
        await blockToken(normalizeToken(authorization), jwtData.id);
        if (typeof refreshToken === 'string' && refreshToken !== '') {
            const verified = JWTService.verifyRefreshToken(normalizeToken(refreshToken));
            // Only a refresh token of the same user is blocked
            if (verified !== null && String(verified.id) === String(jwtData.id)) {
                await blockToken(normalizeToken(refreshToken), jwtData.id);
            }
        }
    }

    /** The account that already has this email (logically deleted ones too), or null. */
    private async accountWithEmail(email: unknown): Promise<User | null> {
        if (typeof email !== 'string' || email.trim() === '') {
            return null;
        }
        await this.users.ready();
        return await this.users.getRepository().findOne({ where: { email: normalizeEmail(email) } }) ?? null;
    }

    /**
     * Someone tried to register with an email that already has an account: the owner gets a notice
     * (log in or reset the password). Returns the email, the same answer as a new registration.
     */
    private async noticeExistingEmail(reqHandler: RequestHandler, existing: User, email: string): Promise<string> {
        if (!existing.is_deleted) {
            await this.sendTemplateEmail(existing, ConstTemplate.REGISTER_EXISTING_EMAIL, {
                userName: existing.first_name + " " + existing.last_name
            });
        }
        await insertLogTracking(reqHandler, `Register attempt with an existing email`, ConstStatusJson.SUCCESS,
            null, String(existing.id), ConstLogs.LOGIN_TRACKING);
        return email;
    }

    /** Publishes user.login_failed (the audit writes it). */
    private async loginFailed(reqHandler: RequestHandler, userId: string | null, reason: LoginFailureReason): Promise<void> {
        await eventBus.publish("user.login_failed", { userId, reason, context: eventContextOf(reqHandler.getResponse(), userId) });
    }

    /** Sends an email of the catalog (EmailCatalog.ts); a failure is logged by the email service and never breaks the request. */
    private async sendTemplateEmail(user: User, template: string, variables: { [key: string]: string }): Promise<void> {
        await sendTemplatedEmail(template, user.email, user.language, variables);
    }
}