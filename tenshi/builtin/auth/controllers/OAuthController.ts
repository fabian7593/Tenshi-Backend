import { config } from "@TenshiJS/index";
import { UserRepository } from "@TenshiJS/builtin/user";
import { ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { OAuthIdentity } from "@TenshiJS/entity/OAuthIdentity";
import { RequestHandler } from "@TenshiJS/generics";
import GenericController from "@TenshiJS/generics/Controller/GenericController";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { maskSecretsForLog } from "@TenshiJS/utils/httpUtils";
import { answerRuleErrorOrGeneral, RuleTable } from "@TenshiJS/errors/answerRuleError";
import { SESSION_LIMIT_RULES } from "@TenshiJS/builtin/auth/utils/AuthErrorRules";
import { OAuthError } from "@TenshiJS/oauth/OAuthErrors";
import { OAuthLoginService } from "@TenshiJS/builtin/auth/services/OAuthLoginService";
import { requestLanguage } from "@TenshiJS/i18n/PersonLanguage";
import { OAUTH_ACCOUNT_RULES, OAUTH_PROVIDER_RULES } from "@TenshiJS/builtin/auth/utils/OAuthErrorRules";
import { answerLogin } from "@TenshiJS/builtin/auth/services/answerLogin";

/*
    The routes of the social login (see OAuthRoutes.ts):

      GET    /auth/oauth/:provider/start      (browser)  ?client_state= (required, ties the login to the client) -> 302 to the provider
      GET    /auth/oauth/:provider/callback   (browser)  -> 302 to OAUTH.FRONTEND_REDIRECT_URL?code=...  (a link: ?code=...&mode=link)
      POST   /auth/oauth/exchange             { code, client_state }   -> the tokens (or the 2FA challenge)
      POST   /auth/oauth/:provider/link       (JWT)      -> { authorization_url } to link a provider
      POST   /auth/oauth/link/confirm         (JWT)      { code } -> links the provider, if this session started the link
      GET    /auth/oauth/identities           (JWT)      -> the linked providers
      DELETE /auth/oauth/:provider            (JWT)      -> unlinks a provider

    The tokens never travel in a URL: the callback gives the front end a code that works once and
    lives OAUTH.EXCHANGE_CODE_TTL_SECONDS, and the front end exchanges it with a POST. A link is never
    made by the callback: it gives a code and the session that asked confirms it. The rules are
    in OAuthLoginService; the errors are answered by the tables of OAuthErrorRules.ts.
*/

function identityToResponse(identity: OAuthIdentity) {
    return {
        provider: identity.provider,
        email: identity.email,
        email_verified: Boolean(identity.email_verified),
        created_date: identity.created_date,
        last_login_at: identity.last_login_at,
    };
}

export default class OAuthController extends GenericController {

    private readonly oauth: OAuthLoginService;

    constructor() {
        super(User, new UserRepository);
        this.oauth = new OAuthLoginService(this.getRepository() as UserRepository);
    }

    private httpExec(reqHandler: RequestHandler): HttpAction {
        return reqHandler.getResponse().locals.httpExec;
    }

    private provider(reqHandler: RequestHandler): string {
        return String(reqHandler.getRequest().params?.provider ?? "").toLowerCase();
    }

    private jwtOf(reqHandler: RequestHandler): JWTObject {
        return reqHandler.getResponse().locals.jwtData;
    }

    /** The answer of an error with [tables] (anything else: a general error). */
    private answerError(reqHandler: RequestHandler, error: unknown, tables: RuleTable[]): Promise<any> {
        return answerRuleErrorOrGeneral(this.httpExec(reqHandler), error, [...tables, SESSION_LIMIT_RULES], { method: reqHandler.getMethod(), controller: this.getControllerName() });
    }

    /** Writes why the flow failed (the details stay on the server). */
    private async logFailure(reqHandler: RequestHandler, error: any): Promise<void> {
        const status = error instanceof OAuthError ? 401 : 500;
        await insertLogBackend(reqHandler.getMethod(), this.getControllerName(),
            `Social login failed: ${maskSecretsForLog(String(error?.message ?? error))}`, status, ConstStatusJson.ERROR, null, null);
    }

    /**
     * Sends the browser to the front end with [params] (?code=, ?mode=, ?error=). Without
     * OAUTH.FRONTEND_REDIRECT_URL the same values are answered as JSON.
     */
    private toFrontend(reqHandler: RequestHandler, params: Record<string, string>, ok: boolean) {
        const target = String(config.OAUTH.FRONTEND_REDIRECT_URL ?? "").trim();
        const res = reqHandler.getResponse();
        res.setHeader("Cache-Control", "no-store");
        if (target === "") {
            return ok ? this.httpExec(reqHandler).successAction(params, ConstHTTPRequest.LOGIN_SUCCESS)
                      : this.httpExec(reqHandler).unauthorizedError(ConstMessagesJson.OAUTH_INVALID_CODE);
        }
        const url = new URL(target);
        for (const [key, value] of Object.entries(params)) {
            url.searchParams.set(key, value);
        }
        return res.redirect(302, url.toString());
    }

    /** GET /auth/oauth/:provider/start: 302 to the login page of the provider. */
    async start(reqHandler: RequestHandler): Promise<any> {
        try {
            const clientState = reqHandler.getRequest().query?.client_state;
            const authorizationUrl = await this.oauth.start(this.provider(reqHandler), { clientState });
            reqHandler.getResponse().setHeader("Cache-Control", "no-store");
            return reqHandler.getResponse().redirect(302, authorizationUrl);
        } catch (error) {
            if (error instanceof OAuthError) await this.logFailure(reqHandler, error);
            return this.answerError(reqHandler, error, [OAUTH_PROVIDER_RULES]);
        }
    }

    /**
     * GET /auth/oauth/:provider/callback?code=&state=: the provider sends the browser here. Answers a
     * redirect to the front end with a single-use ?code= (login), ?code= and ?mode=link (a link, confirmed later) or ?error=.
     */
    async callback(reqHandler: RequestHandler): Promise<any> {
        const provider = this.provider(reqHandler);
        try {
            const result = await this.oauth.finish(provider, reqHandler.getRequest().query as Record<string, unknown>,
                                                   eventContextOf(reqHandler.getResponse()), requestLanguage(reqHandler.getRequest().headers?.["accept-language"]));
            if (result.mode === "link") {
                // Not linked yet: the session that started the link confirms this code (POST /auth/oauth/link/confirm)
                return this.toFrontend(reqHandler, { code: String(result.linkCode), mode: "link", provider }, true);
            }
            const code = await this.oauth.issueExchangeCode(result.userId, provider, result.stateHash);
            return this.toFrontend(reqHandler, { code, provider }, true);
        } catch (error: any) {
            await this.logFailure(reqHandler, error);
            const code = error instanceof OAuthError ? error.code : "provider_error";
            return this.toFrontend(reqHandler, { error: code, provider }, false);
        }
    }

    /** POST /auth/oauth/exchange { code, client_state }: the tokens of the user of the code (or the 2FA challenge). */
    async exchange(reqHandler: RequestHandler): Promise<any> {
        try {
            return answerLogin(this.httpExec(reqHandler), await this.oauth.login(reqHandler.getRequest().body?.code, reqHandler, reqHandler.getRequest().body?.client_state));
        } catch (error) {
            return this.answerError(reqHandler, error, [OAUTH_ACCOUNT_RULES]);
        }
    }

    /** POST /auth/oauth/:provider/link (JWT): the address the browser opens to link a provider. */
    async link(reqHandler: RequestHandler): Promise<any> {
        try {
            const authorizationUrl = await this.oauth.start(this.provider(reqHandler), { linkUserId: String(this.jwtOf(reqHandler).id) });
            return this.httpExec(reqHandler).successAction({ authorization_url: authorizationUrl }, ConstMessagesJson.OAUTH_LINK_STARTED);
        } catch (error) {
            if (error instanceof OAuthError) await this.logFailure(reqHandler, error);
            return this.answerError(reqHandler, error, [OAUTH_PROVIDER_RULES]);
        }
    }

    /** POST /auth/oauth/link/confirm { code } (JWT): links the provider of the code, when this session is the one that started the link. */
    async confirmLink(reqHandler: RequestHandler): Promise<any> {
        try {
            const provider = await this.oauth.confirmLink(String(this.jwtOf(reqHandler).id), reqHandler.getRequest().body?.code, eventContextOf(reqHandler.getResponse()));
            return this.httpExec(reqHandler).successAction({ provider }, ConstMessagesJson.OAUTH_LINK_CONFIRMED);
        } catch (error) {
            return this.answerError(reqHandler, error, [OAUTH_ACCOUNT_RULES, OAUTH_PROVIDER_RULES]);
        }
    }

    /** GET /auth/oauth/identities (JWT): the providers linked to the account. */
    async identities(reqHandler: RequestHandler): Promise<any> {
        try {
            const identities = await this.oauth.listIdentities(String(this.jwtOf(reqHandler).id));
            return this.httpExec(reqHandler).successAction(identities.map(identityToResponse), ConstHTTPRequest.GET_ALL_SUCCESS);
        } catch (error) {
            return this.answerError(reqHandler, error, []);
        }
    }

    /** DELETE /auth/oauth/:provider (JWT): unlinks a provider (never the only way to log in). */
    async unlink(reqHandler: RequestHandler): Promise<any> {
        try {
            await this.oauth.unlink(this.jwtOf(reqHandler).id, this.provider(reqHandler), eventContextOf(reqHandler.getResponse()));
            return this.httpExec(reqHandler).successAction(null, ConstMessagesJson.OAUTH_UNLINKED);
        } catch (error) {
            return this.answerError(reqHandler, error, [OAUTH_ACCOUNT_RULES]);
        }
    }
}
