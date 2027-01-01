import { config } from "@TenshiJS/index";
import { UserDTO, UserRepository } from "@TenshiJS/builtin/user";
import { ConstGeneral, ConstHTTPRequest, ConstMessagesJson, ConstMessages, ConstStatusJson } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { RequestHandler } from "@TenshiJS/generics";
import GenericController from "@TenshiJS/generics/Controller/GenericController";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import Validations from "@TenshiJS/helpers/Validations";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { answerRuleError } from "@TenshiJS/errors/answerRuleError";
import { AuthRuleError, AuthService, CheckedRegistration } from "@TenshiJS/builtin/auth/services/AuthService";
import { AUTH_RULES, SESSION_LIMIT_RULES } from "@TenshiJS/builtin/auth/utils/AuthErrorRules";
import { answerLogin } from "@TenshiJS/builtin/auth/services/answerLogin";
import { PasswordPolicy } from "@TenshiJS/security/PasswordPolicy";
import { clientIpAddress } from "@TenshiJS/utils/trustedClientIp";
import { acceptsJson } from "@TenshiJS/utils/acceptsJson";

/*
    The account routes of the auth module (see AuthRoutes.ts): register, login, logout, refresh token,
    activation link, recover user, forgot and reset password. The controller only reads the request,
    calls AuthService (where the rules and the security notes are) and answers; a refusal is an
    AuthRuleError answered by AUTH_RULES.
*/

export default class AuthController extends GenericController{

    private static deprecationLogged = false;
    private readonly auth: AuthService;

    constructor() {
        super(User, new UserRepository);
        this.auth = new AuthService(this.getRepository() as UserRepository);
    }

    private httpExec(reqHandler: RequestHandler): HttpAction {
        return reqHandler.getResponse().locals.httpExec;
    }

    /** The JWT of the request (null without one). */
    private jwtOf(reqHandler: RequestHandler): JWTObject | null {
        return reqHandler.getResponse().locals.jwtData ?? null;
    }

    /**
     * The answer of an error: a rule of AUTH_RULES, else a 500 with a reference ([whileSaving]: the
     * database error of a failure while saving, otherwise the general error).
     */
    private async answerError(reqHandler: RequestHandler, error: unknown, whileSaving: boolean = false): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        // A locked account that opens by itself says when (Retry-After)
        if (error instanceof AuthRuleError && error.retryAfterSeconds !== null) {
            reqHandler.getResponse().setHeader('Retry-After', String(error.retryAfterSeconds));
        }
        const answered = await answerRuleError(httpExec, error, [AUTH_RULES, SESSION_LIMIT_RULES]);
        if (answered !== null) return answered;
        return whileSaving
            ? httpExec.databaseError(error, null, reqHandler.getMethod(), this.getControllerName())
            : httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
    }

    /**
     * POST /auth/register. The answer is the same whether the email already has an account or not
     * ({ email } and "check your email"); optional consents in the body, and the answer about the news, are saved with the account.
     */
    async register(reqHandler: RequestHandler) : Promise<any>{
        return this.getService().insertService(reqHandler, async (_jwtData, httpExec) => {
            const userBody = reqHandler.getAdapter().entityFromPostBody();

            let checked: CheckedRegistration;
            try {
                const body = reqHandler.getRequest().body;
                checked = await this.auth.checkRegistration(reqHandler, userBody, body?.consents, body?.plan_intent, body?.news_emails);
            } catch (error) {
                return this.answerError(reqHandler, error);
            }
            if (checked.existing) {
                return httpExec.successAction({ email: checked.email }, ConstMessagesJson.REGISTER_EMAIL_SENT);
            }

            try {
                return httpExec.successAction(await this.auth.saveRegistration(reqHandler, checked), ConstMessagesJson.REGISTER_EMAIL_SENT);
            } catch (error) {
                return this.answerError(reqHandler, error, true);
            }
        });
    }

    /** POST /auth/login: the tokens, or the 2FA challenge when the account has 2FA on. */
    async loginUser(reqHandler: RequestHandler){
        return this.getService().insertService(reqHandler, async (_jwtData, httpExec) => {
            const credentials = (reqHandler.getAdapter() as UserDTO).userFromBodyLogin();
            try {
                return answerLogin(httpExec, await this.auth.login(reqHandler, credentials));
            } catch (error) {
                return this.answerError(reqHandler, error, true);
            }
        });
    }

    /** POST /auth/logout: blocks the access token and the refresh token of the body, and ends the session. */
    async logoutUser(reqHandler: RequestHandler){
        try {
            await this.auth.logout(reqHandler, reqHandler.getRequest().headers[ConstGeneral.HEADER_AUTH],
                                   this.jwtOf(reqHandler), reqHandler.getRequest().body?.refresh_token);
            return this.httpExec(reqHandler).successAction(null, ConstHTTPRequest.LOGOUT_SUCCESS);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** POST /auth/logout_all: closes every session of the account. */
    async logoutAllSessions(reqHandler: RequestHandler){
        try {
            await this.auth.logoutAll(reqHandler, reqHandler.getRequest().headers[ConstGeneral.HEADER_AUTH],
                                      this.jwtOf(reqHandler), reqHandler.getRequest().body?.refresh_token);
            return this.httpExec(reqHandler).successAction(null, ConstMessagesJson.SESSIONS_CLOSED);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /**
     * POST /auth/refresh_token with { "refresh_token": "..." }: a new access token (and a new refresh token
     * when JWT.REFRESH_TOKEN.ROTATE is on). The deprecated GET /refresh_token/:refreshToken (the token in the URL
     * ends up in proxy logs: migrate the clients to the body version) answers a Deprecation header and a Link
     * to the new route while AUTH.LEGACY_GET_REFRESH is on (off by default: only for apps of 1.x); with it off it answers 404.
     */
    async refreshToken(reqHandler: RequestHandler){
        try {
            const fromParams = reqHandler.getRequest().params?.refreshToken;
            if (typeof fromParams === 'string') {
                if (config.AUTH.LEGACY_GET_REFRESH !== true) {
                    return this.httpExec(reqHandler).dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.ROUTE_DONT_EXISTS);
                }
                reqHandler.getResponse().setHeader('Deprecation', 'true');
                reqHandler.getResponse().setHeader('Link', '</auth/refresh_token>; rel="successor-version"');
                if (!AuthController.deprecationLogged) {
                    AuthController.deprecationLogged = true;
                    console.warn(ConstMessages.DEPRECATED_REFRESH_ROUTE);
                }
            }
            const refreshed = await this.auth.refresh(reqHandler.getRequest().body?.refresh_token ?? fromParams, reqHandler);
            return this.httpExec(reqHandler).successAction((reqHandler.getAdapter() as UserDTO).refreshToResponse(refreshed.accessToken, refreshed.refreshToken), ConstHTTPRequest.REFRESH_TOKEN_SUCCESS);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** GET /active_user/:registerToken and /confirmation_register/:registerToken: activates the account (the link works once). */
    async activeRegisterUser(reqHandler: RequestHandler){
        try {
            const user = await this.auth.activate(String(reqHandler.getRequest().params.registerToken ?? ''));
            // A client that asks for JSON (a front end page) always gets it; a browser gets the page while
            // debugging the backend, and JSON in production
            if (config.SERVER.IS_DEBUGGING && !acceptsJson(reqHandler.getRequest())) {
                return this.httpExec(reqHandler).getHtml(this.auth.activationPage(user));
            }
            return this.httpExec(reqHandler).successAction(null, ConstMessagesJson.REGISTER_CONFIRMATION_SUCCESSFUL);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** POST /auth/recover_user: a new activation link by email (the same answer whether the account exists or not). */
    async recoverUserByEmail(reqHandler: RequestHandler){
        try {
            const validation: Validations = reqHandler.getResponse().locals.validation;
            if (!this.validateRequiredFields(reqHandler, validation)) { return; }
            if (!this.validateRegex(reqHandler, validation)) { return; }

            await this.auth.recoverAccount(reqHandler, (reqHandler.getAdapter() as UserDTO).userFromBodyRecoverUserByEmail().email);
            return this.httpExec(reqHandler).successAction(null, ConstMessagesJson.RECOVERY_EMAIL_SENT);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /**
     * POST /auth/resend_confirmation { email }: a new confirmation email, always the same 200 answer (whether the
     * account exists, is confirmed or not). Limited per email and per IP.
     */
    async resendConfirmation(reqHandler: RequestHandler){
        try {
            await this.auth.resendConfirmation(reqHandler, reqHandler.getRequest().body?.email, clientIpAddress(reqHandler.getRequest()));
            return this.httpExec(reqHandler).successAction(null, ConstMessagesJson.CONFIRMATION_EMAIL_SENT);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** POST /forgot_password: the reset password link by email (the same answer whether the account exists or not). */
    async forgotPassword(reqHandler: RequestHandler){
        try {
            const validation: Validations = reqHandler.getResponse().locals.validation;
            if (!this.validateRequiredFields(reqHandler, validation)) { return; }
            if (!this.validateRegex(reqHandler, validation)) { return; }

            await this.auth.forgotPassword(reqHandler, reqHandler.getRequest().body?.email);
            return this.httpExec(reqHandler).successAction(null, ConstMessagesJson.RECOVERY_EMAIL_SENT);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** GET /verify_forgot_password/:forgotPassToken: redirects to the reset password page of the front end. */
    async verifyForgotPassToken(reqHandler: RequestHandler){
        try {
            const url = await this.auth.resetPageUrl(String(reqHandler.getRequest().params.forgotPassToken ?? ''));
            // A client that asks for JSON gets the address instead of the redirect
            if (acceptsJson(reqHandler.getRequest())) {
                return this.httpExec(reqHandler).successAction({ reset_url: url }, ConstMessagesJson.RESET_LINK_VALID);
            }
            return reqHandler.getResponse().redirect(url);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** GET /auth/password-policy: the rules a password follows (never the list of passwords). Public: it needs the API key, not a JWT. */
    async passwordPolicy(reqHandler: RequestHandler){
        return this.httpExec(reqHandler).successAction(PasswordPolicy.describe(), ConstMessagesJson.PASSWORD_POLICY_SUCCESS);
    }

    /** POST /reset_password/:forgotPassToken { password }: sets the new password (the link works once). */
    async resetPassword(reqHandler: RequestHandler){
        const password = reqHandler.getRequest().body?.password;
        let user: User;
        try {
            user = await this.auth.checkPasswordReset(String(reqHandler.getRequest().params.forgotPassToken ?? ''), password);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
        try {
            await this.auth.resetPassword(reqHandler, user, password);
            return this.httpExec(reqHandler).successAction(user.email, ConstMessagesJson.RESET_PASSWORD);
        } catch (error) {
            return this.answerError(reqHandler, error, true);
        }
    }
}
