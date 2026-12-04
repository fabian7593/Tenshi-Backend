import { config } from "@TenshiJS/index";
import { requiredFields } from "@TenshiJS/errors/FieldErrors";
import { UserRepository, verifyPassword } from "@TenshiJS/builtin/user";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";
import { RequestHandler } from "@TenshiJS/generics";
import GenericController from "@TenshiJS/generics/Controller/GenericController";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { AuthTicketKind, AuthTicketRepository, ValidTicket } from "@TenshiJS/security/AuthTicketRepository";
import { AccountLock } from "@TenshiJS/builtin/auth/services/AccountLock";
import { SessionService, ChallengePayload } from "@TenshiJS/builtin/auth/services/SessionService";
import { TwoFactorError, TwoFactorService } from "@TenshiJS/builtin/auth/services/TwoFactorService";
import { TWO_FACTOR_RULES } from "@TenshiJS/builtin/auth/utils/TwoFactorErrorRules";
import { answerRuleErrorOrGeneral } from "@TenshiJS/errors/answerRuleError";
import { SESSION_LIMIT_RULES } from "@TenshiJS/builtin/auth/utils/AuthErrorRules";
import RecoveryCodeRepository from "@TenshiJS/builtin/auth/repositories/RecoveryCodeRepository";

/*
    The routes of 2FA (see TwoFactorRoutes.ts). Two groups:

     - with the JWT of a logged-in user: status, setup, confirm, disable;
     - without JWT, with the challenge a login answered: verify (the second step of a login), and
       enroll / enroll confirm (a role that requires 2FA sets it up before its first session).

    Wrong codes count as failed logins (SERVER.FAIL_LOGIN_MAX_NUMBER locks the account) and burn the
    challenge after TWO_FACTOR.MAX_ATTEMPTS; the routes also have their own rate limit per client IP.
*/

export default class TwoFactorController extends GenericController {

    private readonly twoFactor: TwoFactorService;
    private readonly sessions: SessionService;
    private readonly tickets: AuthTicketRepository;
    private readonly accountLock: AccountLock;
    private readonly recoveryCodes: RecoveryCodeRepository;

    constructor() {
        super(User, new UserRepository);
        const users = this.getRepository() as UserRepository;
        this.recoveryCodes = new RecoveryCodeRepository();
        this.twoFactor = new TwoFactorService(users, this.recoveryCodes);
        this.tickets = new AuthTicketRepository();
        this.sessions = new SessionService(users, this.tickets);
        this.accountLock = new AccountLock(users);
    }

    private httpExec(reqHandler: RequestHandler): HttpAction {
        return reqHandler.getResponse().locals.httpExec;
    }

    /** The full row of the user of the JWT, or null (401 already answered). */
    private async currentUser(reqHandler: RequestHandler): Promise<User | null> {
        const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
        const user: User | null = jwtData ? await this.getRepository().findById(jwtData.id, true) : null;
        if (!user) {
            this.httpExec(reqHandler).unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
            return null;
        }
        return user;
    }

    /** The active user of a valid challenge of [kind], or null (401 already answered). */
    private async userOfChallenge(reqHandler: RequestHandler, kind: AuthTicketKind): Promise<{ user: User; ticket: ValidTicket; challenge: string } | null> {
        const httpExec = this.httpExec(reqHandler);
        const challenge = reqHandler.getRequest().body?.challenge;
        if (typeof challenge !== "string" || challenge.trim() === "") {
            httpExec.validationError(ConstMessagesJson.REQUIRED_FIELDS, requiredFields(["challenge"]));
            return null;
        }
        const ticket = await this.tickets.findValid(kind, challenge);
        const user: User | null = ticket?.userId ? await this.getRepository().findById(ticket.userId, true) : null;
        if (!ticket || !user || user.account_status !== AccountStatusEnum.Active) {
            httpExec.unauthorizedError(ConstMessagesJson.TWO_FACTOR_INVALID_CHALLENGE);
            return null;
        }
        return { user, ticket, challenge };
    }

    /** The answer of a TwoFactorError (any other error is a general error). */
    private async answerError(reqHandler: RequestHandler, error: any) {
        return answerRuleErrorOrGeneral(this.httpExec(reqHandler), error, [TWO_FACTOR_RULES, SESSION_LIMIT_RULES], { method: reqHandler.getMethod(), controller: this.getControllerName() });
    }

    //*************************************** */
    //   With the JWT of a logged-in user
    //*************************************** */

    /** GET /auth/2fa/status: whether 2FA is on, whether the role requires it, and the recovery codes left. */
    async status(reqHandler: RequestHandler): Promise<any> {
        try {
            const user = await this.currentUser(reqHandler);
            if (!user) return;
            return this.httpExec(reqHandler).successAction({
                enabled: Boolean(user.two_factor_enabled),
                required_by_role: TwoFactorService.requiredForRole(user.role_code),
                recovery_codes_left: user.two_factor_enabled ? await this.recoveryCodes.countUnused(String(user.id)) : 0,
            }, ConstHTTPRequest.GET_BY_ID_SUCCESS);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** POST /auth/2fa/setup: a new secret and its otpauth URI (2FA stays off until confirm). */
    async setup(reqHandler: RequestHandler): Promise<any> {
        try {
            const user = await this.currentUser(reqHandler);
            if (!user) return;
            const setup = await this.twoFactor.startSetup(user);
            return this.httpExec(reqHandler).successAction(setup, ConstMessagesJson.TWO_FACTOR_SETUP_STARTED);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** POST /auth/2fa/confirm { code }: turns 2FA on and answers the recovery codes (only this once). */
    async confirm(reqHandler: RequestHandler): Promise<any> {
        try {
            const user = await this.currentUser(reqHandler);
            if (!user) return;
            const code = reqHandler.getRequest().body?.code;
            if (typeof code !== "string" && typeof code !== "number") {
                return this.httpExec(reqHandler).validationError(ConstMessagesJson.REQUIRED_FIELDS, requiredFields(["code"]));
            }
            const recoveryCodes = await this.twoFactor.confirmSetup(user, String(code), eventContextOf(reqHandler.getResponse()));
            return this.httpExec(reqHandler).successAction({ recovery_codes: recoveryCodes }, ConstMessagesJson.TWO_FACTOR_ENABLED);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /**
     * POST /auth/2fa/disable { password, code }: turns 2FA off. The password (when the account has
     * one) and a code of the app or a recovery code are required: a stolen token alone is not enough.
     */
    async disable(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const user = await this.currentUser(reqHandler);
            if (!user) return;
            const { password, code } = reqHandler.getRequest().body ?? {};
            if (typeof code !== "string" || (user.has_password && typeof password !== "string")) {
                return httpExec.validationError(ConstMessagesJson.REAUTHENTICATION_REQUIRED);
            }
            if (TwoFactorService.requiredForRole(user.role_code)) {
                return httpExec.forbiddenError(ConstMessagesJson.TWO_FACTOR_REQUIRED_BY_ROLE);
            }
            if (!user.two_factor_enabled) {
                return httpExec.dynamicError(ConstStatusJson.CONFLICT, ConstMessagesJson.TWO_FACTOR_NOT_ENABLED);
            }

            const passwordOk = !user.has_password || await verifyPassword(password, user.password);
            const codeOk = passwordOk && await this.twoFactor.verifyCode(user, code);
            if (!passwordOk || !codeOk) {
                await this.accountLock.registerFailure(String(user.id));
                return httpExec.unauthorizedError(passwordOk ? ConstMessagesJson.TWO_FACTOR_INVALID_CODE : ConstMessagesJson.INVALID_CREDENTIALS);
            }

            await this.twoFactor.disable(user, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(null, ConstMessagesJson.TWO_FACTOR_DISABLED);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    //*************************************** */
    //   Without JWT: the challenge of a login
    //*************************************** */

    /**
     * POST /auth/2fa/verify { challenge, code }: the second step of a login. A code of the app or a
     * recovery code gives the tokens.
     */
    async verify(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const code = reqHandler.getRequest().body?.code;
            if (typeof code !== "string" || code.trim() === "") {
                return httpExec.validationError(ConstMessagesJson.REQUIRED_FIELDS, requiredFields(["code"]));
            }
            const found = await this.userOfChallenge(reqHandler, "two_factor_login");
            if (!found) return;
            const { user, ticket, challenge } = found;
            const context = eventContextOf(reqHandler.getResponse(), user.id);

            const lock = await this.accountLock.check(user);
            if (lock.locked) {
                await eventBus.publish("user.login_failed", { userId: String(user.id), reason: "account_locked", context });
                if (lock.retryAfterSeconds !== null) {
                    reqHandler.getResponse().setHeader("Retry-After", String(lock.retryAfterSeconds));
                }
                return httpExec.dynamicError(ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.ACCOUNT_LOCKED);
            }

            if (!(await this.twoFactor.verifyCode(user, code))) {
                // A wrong code counts like a wrong password, and the challenge has only a few tries
                await this.accountLock.registerFailure(String(user.id));
                await this.tickets.registerFailedAttempt("two_factor_login", challenge, Number(config.TWO_FACTOR.MAX_ATTEMPTS) || 5);
                await eventBus.publish("user.login_failed", { userId: String(user.id), reason: "wrong_two_factor_code", context });
                return httpExec.unauthorizedError(ConstMessagesJson.TWO_FACTOR_INVALID_CODE);
            }

            // Single use: a second request with the same challenge gets nothing
            if (!(await this.tickets.consume("two_factor_login", challenge))) {
                return httpExec.unauthorizedError(ConstMessagesJson.TWO_FACTOR_INVALID_CHALLENGE);
            }
            const payload = ticket.payload as ChallengePayload;
            const tokens = await this.sessions.issueSession(user, reqHandler, payload.method ?? "password", payload.provider, true);
            return httpExec.successAction(tokens, ConstHTTPRequest.LOGIN_SUCCESS);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** POST /auth/2fa/enroll { challenge }: the setup of a user whose role requires 2FA (before the first session). */
    async enroll(reqHandler: RequestHandler): Promise<any> {
        try {
            const found = await this.userOfChallenge(reqHandler, "two_factor_enroll");
            if (!found) return;
            const setup = await this.twoFactor.startSetup(found.user);
            return this.httpExec(reqHandler).successAction(setup, ConstMessagesJson.TWO_FACTOR_SETUP_STARTED);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /**
     * POST /auth/2fa/enroll/confirm { challenge, code }: turns 2FA on and gives the tokens and the
     * recovery codes.
     */
    async enrollConfirm(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const code = reqHandler.getRequest().body?.code;
            if (typeof code !== "string" || code.trim() === "") {
                return httpExec.validationError(ConstMessagesJson.REQUIRED_FIELDS, requiredFields(["code"]));
            }
            const found = await this.userOfChallenge(reqHandler, "two_factor_enroll");
            if (!found) return;
            const { user, ticket, challenge } = found;

            let recoveryCodes: string[];
            try {
                recoveryCodes = await this.twoFactor.confirmSetup(user, code, eventContextOf(reqHandler.getResponse(), user.id));
            } catch (error) {
                if (error instanceof TwoFactorError && error.code === "invalid_code") {
                    await this.tickets.registerFailedAttempt("two_factor_enroll", challenge, Number(config.TWO_FACTOR.MAX_ATTEMPTS) || 5);
                }
                throw error;
            }
            if (!(await this.tickets.consume("two_factor_enroll", challenge))) {
                return httpExec.unauthorizedError(ConstMessagesJson.TWO_FACTOR_INVALID_CHALLENGE);
            }
            const payload = ticket.payload as ChallengePayload;
            const tokens = await this.sessions.issueSession(user, reqHandler, payload.method ?? "password", payload.provider, true);
            return httpExec.successAction({ ...tokens, recovery_codes: recoveryCodes }, ConstMessagesJson.TWO_FACTOR_ENABLED);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }
}
