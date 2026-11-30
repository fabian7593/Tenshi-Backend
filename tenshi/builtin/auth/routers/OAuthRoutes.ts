import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import OAuthController from "@TenshiJS/builtin/auth/controllers/OAuthController";

/**
 * Social login with OAuth 2.0 / OpenID Connect. Module oauth (MODULES.oauth, behind the gate of the module) and each provider's
 * OAUTH.PROVIDERS.<NAME>.ENABLED are read on every request, so a provider is turned on or off by
 * editing the configuration (no restart). Off = 404 with a message that names the key to set.
 *
 *   GET    /auth/oauth/:provider/start       public, no API key (a link of the front end)
 *   GET    /auth/oauth/:provider/callback    public, no API key (the provider sends the browser here)
 *   POST   /auth/oauth/exchange              public (API key)   { code }
 *   POST   /auth/oauth/:provider/link        JWT
 *   GET    /auth/oauth/identities            JWT
 *   DELETE /auth/oauth/:provider             JWT
 *
 * :provider is google, github or linkedin. The public routes are in HTTP_REQUEST.REQUEST_WITHOUT_JWT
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

        this.router.delete(`${base}/:provider`, (req: Request, res: Response) =>
            controller().unlink(this.handler(req, res, "oauthUnlink")));
    }
}

export default OAuthRoutes;
