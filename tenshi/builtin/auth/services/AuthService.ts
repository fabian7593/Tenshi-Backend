import { config } from "@TenshiJS/index";
import { ConstLogs, ConstRegex, ConstStatusJson, ConstTemplate, ConstUrls } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import JWTService from "@TenshiJS/helpers/JWT";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { RuleError } from "@TenshiJS/errors/RuleError";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import EmailService from "@TenshiJS/services/EmailServices/EmailService";
import { getEmailTemplate, getMessageEmail } from "@TenshiJS/utils/htmlTemplateUtils";
import { insertLogTracking } from "@TenshiJS/utils/logsUtils";
import { blockToken, closeSessionsSignedBefore, isSessionClosed, isTokenBlocked, normalizeToken } from "@TenshiJS/utils/nodeCacheUtils";
import { hashPassword, safeEqual, verifyPassword, verifyPasswordAgainstDummy } from "@TenshiJS/utils/encryptionUtils";
import { getRegex } from "@TenshiJS/utils/jsonUtils";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { LoginFailureReason } from "@TenshiJS/events/TenshiEvents";
import { organizationOfToken } from "@TenshiJS/tenancy/TenantClaims";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import { AccountLock } from "@TenshiJS/builtin/auth/services/AccountLock";
import { LoginOutcome, SessionService, claimsOf } from "@TenshiJS/builtin/auth/services/SessionService";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import ConsentRepository, { ConsentInput } from "@TenshiJS/builtin/privacy/repositories/ConsentRepository";
import { parseConsentList } from "@TenshiJS/builtin/privacy/validations/ConsentValidations";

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
    | "required_fields"        // the body misses what the route needs
    | "consent_type_unknown"   // a consent of the register body is of an unknown type
    | "role_not_public"        // the role of the register body is not open for registration
    | "invalid_credentials"    // unknown account or wrong password (the same answer for both)
    | "account_locked"         // too many failed logins (SERVER.FAIL_LOGIN_MAX_NUMBER)
    | "invalid_token"          // a token or a link that is not valid (any more)
    | "password_policy";       // the new password does not follow PASSWORD_REQUIRED_REGEX

export class AuthRuleError extends RuleError<AuthRuleCode> {
    /** The seconds until a locked account opens by itself (the Retry-After header), or null. */
    constructor(code: AuthRuleCode, message: string, public readonly retryAfterSeconds: number | null = null) {
        super(code, message);
    }
}

/** A registration that passed its checks: what to save, or that the email already has an account. */
export type CheckedRegistration =
    | { existing: true; email: string }
    | { existing: false; userBody: any; consents: ConsentInput[] };

/** The checks of POST /auth/login: an email or a user name, and a password. */
export interface LoginCredentials {
    email?: unknown;
    user_name?: unknown;
    password?: unknown;
}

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
     */
    async checkRegistration(reqHandler: RequestHandler, userBody: any, rawConsents: unknown): Promise<CheckedRegistration> {
        // The consents are checked before any work (an unknown type is the client's mistake)
        const consents: ConsentInput[] | null = parseConsentList(rawConsents);
        if (consents === null) {
            throw new AuthRuleError("consent_type_unknown", "A consent of the body has an unknown type");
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
        return { existing: false, userBody, consents };
    }

    /**
     * Saves a checked registration: the account (pending until the emailed link activates it) and its
     * consents in one transaction, then the email with the link and the events. Answers the email only.
     */
    async saveRegistration(reqHandler: RequestHandler, registration: { userBody: any; consents: ConsentInput[] }): Promise<{ email: string }> {
        const { userBody, consents } = registration;

        // A new account is never active from the body: it is activated with the emailed link
        userBody.is_active_from_email = false;
        userBody.account_status = AccountStatusEnum.Pending;
        userBody.fail_login_number = 0;
        userBody.has_password = true;

        const registerToken = JWTService.generateRegisterToken({
            id: 0,
            email: userBody.email,
            role: userBody.role_code,
            user_name: userBody.user_name ?? null
        });
        userBody.active_register_token = registerToken;
        userBody.language = userBody.language == null ? config.SERVER.DEFAULT_LANGUAGE : userBody.language;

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

            await this.sendTemplateEmail(user, ConstTemplate.REGISTER_EMAIL, {
                userName: user.first_name + " " + user.last_name,
                confirmationLink: config.COMPANY.BACKEND_HOST + ConstUrls.CONFIRMATION_REGISTER + registerToken
            });

            // After the commit: the subscribers (welcome notification, audit) never see a rolled back account
            const context = eventContextOf(reqHandler.getResponse(), user.id);
            await eventBus.publish("user.registered", { userId: String(user.id), email: user.email, method: "password", context });
            for (const consent of consents) {
                await eventBus.publish("consent.granted", { userId: String(user.id), type: consent.type, version: consent.version, context });
            }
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

    //*************************************** */
    //   Login, logout and tokens
    //*************************************** */

    /**
     * A login with a password: the tokens, or the 2FA challenge when the account has 2FA on
     * (SessionService.continueLogin). Throws AuthRuleError when the login is refused.
     */
    async login(reqHandler: RequestHandler, credentials: LoginCredentials): Promise<LoginOutcome> {
        const password = credentials.password;
        if (typeof password !== 'string' || (typeof credentials.email !== 'string' && typeof credentials.user_name !== 'string')) {
            throw new AuthRuleError("required_fields", "An email or a user name, and a password, are required");
        }

        const user = await this.users.getUserByEmail(credentials as any);
        if (user == null) {
            // Same time and same answer as a wrong password: nobody learns which accounts exist
            await verifyPasswordAgainstDummy(password);
            await insertLogTracking(reqHandler, `Login failed: unknown account`, ConstStatusJson.UNAUTHORIZED, null, null, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, null, "unknown_account");
            throw new AuthRuleError("invalid_credentials", "Wrong email or password");
        }

        // Account lock after FAIL_LOGIN_MAX_NUMBER wrong passwords (or 2FA codes): it unlocks by itself
        // after SERVER.FAIL_LOGIN_LOCK_MINUTES (0 = only the recover_user link unlocks it)
        const lock = await this.accountLock.check(user);
        if (lock.locked) {
            await verifyPasswordAgainstDummy(password);
            await insertLogTracking(reqHandler, `Login refused: account locked`, ConstStatusJson.UNAUTHORIZED, null, user.id, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, String(user.id), "account_locked");
            throw new AuthRuleError("account_locked", "The account is locked", lock.retryAfterSeconds);
        }

        if (!(await verifyPassword(password, user.password))) {
            await this.accountLock.registerFailure(String(user.id));
            await insertLogTracking(reqHandler, `Incorrect Password Login`, ConstStatusJson.UNAUTHORIZED, null, user.id, ConstLogs.LOGIN_TRACKING);
            await this.loginFailed(reqHandler, String(user.id), "wrong_password");
            // The same answer as an unknown account
            throw new AuthRuleError("invalid_credentials", "Wrong email or password");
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
     */
    async refresh(rawToken: unknown): Promise<string> {
        if (typeof rawToken !== 'string' || rawToken.trim() === '') {
            throw new AuthRuleError("required_fields", "The refresh token is required");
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
        if (sessionId !== undefined) {
            if (!(await this.userSessions.isOpen(sessionId, String(user.id)))) {
                throw new AuthRuleError("invalid_token", "The session of the refresh token is closed");
            }
            await this.userSessions.touch(sessionId);
        }

        // The new access token keeps the organization of its session (multi-tenant)
        return JWTService.generateToken(claimsOf(user, user.id, sessionId, organizationOfToken(verify)));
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
        await this.users.update(user.id, {
            is_active_from_email: true,
            account_status: AccountStatusEnum.Active,
            fail_login_number: 0,
            locked_until: null,
            verified_at: new Date(),
            active_register_token: null
        }, false);
        return user;
    }

    /** The HTML page that says the account of [user] is active (answered while SERVER.IS_DEBUGGING). */
    activationPage(user: User): string {
        return getEmailTemplate(ConstTemplate.ACTIVE_ACCOUNT_PAGE, user.language, {
            userName: user.first_name + " " + user.last_name,
            loginUrl: config.COMPANY.LOGIN_URL
        });
    }

    /** Sends a new activation link to the account of [email], when there is one (the caller answers the same either way). */
    async recoverAccount(reqHandler: RequestHandler, email: unknown): Promise<void> {
        if (typeof email !== 'string') {
            throw new AuthRuleError("required_fields", "The email is required");
        }
        const user = await this.users.getUserByEmailParam(email);
        if (user == undefined || user == null) return;

        const recoverEmailToken = JWTService.generateRegisterToken(claimsOf(user, 0));
        // The new link replaces the old ones (single use, see activate)
        await this.users.update(user.id, { active_register_token: recoverEmailToken }, false);
        await this.sendTemplateEmail(user, ConstTemplate.RECOVER_USER_EMAIL, {
            userName: user.first_name + " " + user.last_name,
            recoverLink: config.COMPANY.BACKEND_HOST + ConstUrls.ACTIVE_USER + recoverEmailToken
        });
        await insertLogTracking(reqHandler, `Recover User`, ConstStatusJson.SUCCESS, null, user.id.toString(), ConstLogs.LOGIN_TRACKING);
    }

    /** Sends the reset password link to the account of [email], when there is one (the caller answers the same either way). */
    async forgotPassword(reqHandler: RequestHandler, email: unknown): Promise<void> {
        if (typeof email !== 'string') {
            throw new AuthRuleError("required_fields", "The email is required");
        }
        const user = await this.users.getUserByEmailParam(email);
        if (user == undefined || user == null) return;

        const forgotUserPasswordToken = JWTService.generateForgotPasswordToken(user.email);
        // Stored so the link works once (see resetPassword)
        await this.users.update(user.id, { forgot_password_token: forgotUserPasswordToken }, false);
        await this.sendTemplateEmail(user, ConstTemplate.FORGOT_PASSWORD_EMAIL, {
            userName: user.first_name + " " + user.last_name,
            resetLink: config.COMPANY.FRONT_END_HOST + ConstUrls.FORGOT_PASSWORD_VERIFICATION + forgotUserPasswordToken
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
     * [password] must follow the password policy of the register (PASSWORD_REQUIRED_REGEX).
     */
    async checkPasswordReset(rawToken: string, password: unknown): Promise<User> {
        const user = await this.userOfForgotToken(rawToken);
        const policy = getRegex(ConstRegex.PASSWORD_REQUIRED_REGEX);
        if (typeof password !== 'string' || !new RegExp(policy.regex).test(password)) {
            // The message of the policy is the answer (it says what the password needs)
            throw new AuthRuleError("password_policy", policy.message);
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
            locked_until: null
        }, false);

        // Tokens signed before this second stop working, in every process (JWT.REVOCATION_STORE)
        await closeSessionsSignedBefore(user.id, Math.floor(Date.now() / 1000));
        await this.userSessions.endAll(String(user.id), "password_reset", null);

        await insertLogTracking(reqHandler, `Reset password`, ConstStatusJson.SUCCESS, null, user.id.toString(), ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("user.password_changed", {
            userId: String(user.id), via: "reset", context: eventContextOf(reqHandler.getResponse(), user.id),
        });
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
        return await this.users.getRepository().findOne({ where: { email: email } }) ?? null;
    }

    /**
     * Someone tried to register with an email that already has an account: the owner gets a notice
     * (log in or reset the password). Returns the email, the same answer as a new registration.
     */
    private async noticeExistingEmail(reqHandler: RequestHandler, existing: User, email: string): Promise<string> {
        if (!existing.is_deleted) {
            await this.sendTemplateEmail(existing, ConstTemplate.REGISTER_EXISTING_EMAIL, {
                userName: existing.first_name + " " + existing.last_name,
                loginLink: config.COMPANY.LOGIN_URL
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

    /** Sends an email; a failure is logged by the email service and never breaks the request. */
    private async sendTemplateEmail(user: User, template: string, variables: { [key: string]: string }): Promise<void> {
        const htmlBody = await getEmailTemplate(template, user.language, variables);
        const subject = getMessageEmail(template, user.language ?? config.SERVER.DEFAULT_LANGUAGE);
        await EmailService.getInstance().sendEmail({
            toMail: user.email,
            subject: subject,
            message: htmlBody,
            attachments: []
        });
    }
}
