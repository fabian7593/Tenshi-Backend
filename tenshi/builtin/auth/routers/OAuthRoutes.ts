import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import OAuthController from "@TenshiJS/builtin/auth/controllers/OAuthController";

/**
 * Social login with OAuth 2.0 / OpenID Connect. Module oauth (MODULES.oauth, behind the gate of the module) and each provider's
 * OAUTH.PROVIDERS.<NAME>.ENABLED are read on every request, so a provider is turned on or off by
 * editing the configuration (no restart). Off = 404 with a message that names the key to set.
 *
 *   GET    /auth/oauth/:provider/start       public, no API key (a link of the front end); ?client_state= (required) ties the login to the client
 *   GET    /auth/oauth/:provider/callback    public, no API key (the provider sends the browser here)
 *   POST   /auth/oauth/exchange              public (API key)   { code, client_state }
 *   POST   /auth/oauth/:provider/link        JWT
 *   POST   /auth/oauth/link/confirm          JWT                { code }
 *   GET    /auth/oauth/identities            JWT
 *   DELETE /auth/oauth/:provider             JWT
 *
 * :provider is the name of a registered login provider: google, github and linkedin, and the ones the project
 * registers with registerOAuthProvider() (tenshi/oauth). The names of these routes (identities, exchange, link...) are reserved. The public routes are in HTTP_REQUEST.REQUEST_WITHOUT_JWT
 * (and the first two in REQUEST_WITHOUT_API_KEY); they share the limit OAUTH.RATE_LIMIT.
 */
class OAuthRoutes extends GenericRoutes {
    constructor() {
        super(new OAuthController(), "/auth/oauth");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OAuthController;
        // Read on every request: a change of OAUTH.RATE_LIMIT applies without a restart
        const limit = routeRateLimit("oauth", () => config.OAUTH.RATE_LIMIT);

        this.router.get(`${base}/identities`, (req: Request, res: Response) =>
            controller().identities(this.handler(req, res, "oauthIdentities")));

        this.router.get(`${base}/:provider/start`, limit, (req: Request, res: Response) =>
            controller().start(this.handler(req, res, "oauthStart")));

        this.router.get(`${base}/:provider/callback`, limit, (req: Request, res: Response) =>
            controller().callback(this.handler(req, res, "oauthCallback")));

        this.router.post(`${base}/exchange`, limit, (req: Request, res: Response) =>
            controller().exchange(this.handler(req, res, "oauthExchange")));

        this.router.post(`${base}/:provider/link`, limit, (req: Request, res: Response) =>
            controller().link(this.handler(req, res, "oauthLink")));

        this.router.post(`${base}/link/confirm`, limit, (req: Request, res: Response) =>
            controller().confirmLink(this.handler(req, res, "oauthLinkConfirm")));

        this.router.delete(`${base}/:provider`, (req: Request, res: Response) =>
            controller().unlink(this.handler(req, res, "oauthUnlink")));

        this.describeRoutes(base);
    }

    /** What the contract says about each route (the codes are the stable ones in data.reason, or in ?error= after the callback). */
    private describeRoutes(base: string) {
        this.describe("get", `${base}/:provider/start`, {
            summary: "Start a social login (302 to the provider)",
            description: "Public (no API key, no JWT): a link the browser opens. Answers 302 to the login page of the provider. Required query ?client_state=: a random value of 16 to 128 characters (A-Z a-z 0-9 . _ ~ -) that the client makes, keeps (a web page: sessionStorage; an app or a CLI: memory or its secure storage) and sends again to POST /auth/oauth/exchange; it ties the login to the client that began it (only its SHA-256 is stored, and it is never sent to the provider). Tenshi Frontend always sends it. Errors: 404 data { reason: \"unknown_provider\" | \"disabled\" }, 503 \"not_configured\", 400 \"invalid_client_state\" (missing or not valid).",
            query: { client_state: { type: "string", pattern: "^[A-Za-z0-9._~-]{16,128}$", description: "Client state that ties the login to the client that began it" } },
            queryRequired: ["client_state"],
        });
        this.describe("get", `${base}/:provider/callback`, {
            summary: "The provider sends the browser back here",
            description: "Public (no API key, no JWT). Never answers JSON when OAUTH.FRONTEND_REDIRECT_URL is set: it answers 302 to that address with ?code= (a login: the code of POST /auth/oauth/exchange; a link: ?mode=link and the code of POST /auth/oauth/link/confirm, nothing is linked yet), ?provider=, or ?error=<code>. The codes of ?error=: access_denied, invalid_state, provider_error, invalid_id_token, email_missing, email_not_verified, account_disabled, identity_in_use, provider_already_linked, signup_disabled, role_not_allowed. Without OAUTH.FRONTEND_REDIRECT_URL the same values are answered as JSON.",
        });
        this.describe("post", `${base}/exchange`, {
            summary: "Exchange the code of a social login for the tokens",
            description: "Public (API key, no JWT). The code works once and lives OAUTH.EXCHANGE_CODE_TTL_SECONDS. The client_state is required and must be the same value the client gave to start: another value, or none, answers 401 like a wrong code (and burns the code). With 2FA on it answers the challenge of POST /auth/2fa/verify. Errors: 401 data { reason: \"invalid_code\" }, 400 for a body without code.",
            body: { type: "object", required: ["code", "client_state"], properties: { code: { type: "string" }, client_state: { type: "string", description: "The client_state given to start" } } },
            example: { code: "<code>", client_state: "<client-state>" },
        });
        this.describe("post", `${base}/:provider/link`, {
            noBody: true,
            summary: "Start linking a provider to the account",
            description: "JWT. Answers { authorization_url }: the browser opens it. Linking is tied to this session: the callback gives a code (?mode=link) and POST /auth/oauth/link/confirm, called with this same session, links it.",
            response: { type: "object", properties: { authorization_url: { type: "string" } } },
            responseExample: { authorization_url: "https://accounts.example.com/authorize?..." },
        });
        this.describe("post", `${base}/link/confirm`, {
            summary: "Confirm the link of a provider with the code of the callback",
            description: "JWT. Links the provider account of the code only when the user of this session is the one who started the link. The code works once (a refusal burns it). Errors with data { reason }: 401 \"invalid_code\" (unknown, used or expired), 403 \"link_session_mismatch\" (another session started it: nothing is linked), 409 \"identity_in_use\" (that provider account belongs to another user), 409 \"provider_already_linked\" (the account already has an account of that provider: one per provider), 403 \"account_disabled\". The owner of the account gets an email that says which provider was linked.",
            body: { type: "object", required: ["code"], properties: { code: { type: "string" } } },
            example: { code: "<code>" },
            response: { type: "object", properties: { provider: { type: "string" } } },
            responseExample: { provider: "google" },
        });
        this.describe("get", `${base}/identities`, {
            summary: "The providers linked to the account",
            description: "JWT. At most one account per provider.",
        });
        this.describe("delete", `${base}/:provider`, {
            summary: "Unlink a provider from the account",
            description: "JWT. Errors with data { reason }: 404 \"not_linked\", 409 \"last_login_method\" (it is the only way to log in: set a password or link another provider first).",
        });
    }
}

export default OAuthRoutes;
