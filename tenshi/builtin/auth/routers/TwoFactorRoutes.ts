import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import TwoFactorController from "@TenshiJS/builtin/auth/controllers/TwoFactorController";

/**
 * Two-factor authentication with an authenticator app (TOTP).
 *
 *   With the JWT of a logged-in user:
 *     GET  /auth/2fa/status                          { enabled, required_by_role, recovery_codes_left }
 *     POST /auth/2fa/setup                           -> { otpauth_uri, secret } (the front end draws the QR)
 *     POST /auth/2fa/confirm   { code }              -> turns it on, { recovery_codes } (shown once)
 *     POST /auth/2fa/disable   { password, code }    -> turns it off
 *
 *   Without JWT, with the challenge of a login (public routes, HTTP_REQUEST.REQUEST_WITHOUT_JWT):
 *     POST /auth/2fa/verify          { challenge, code }   -> the tokens (code of the app or recovery code)
 *     POST /auth/2fa/enroll          { challenge }         -> setup for a role that requires 2FA
 *     POST /auth/2fa/enroll/confirm  { challenge, code }   -> turns it on and gives the tokens
 *
 * Every POST shares the limit TWO_FACTOR.RATE_LIMIT (per user with JWT, per client IP without it).
 */
class TwoFactorRoutes extends GenericRoutes {
    constructor() {
        super(new TwoFactorController(), "/auth/2fa");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as TwoFactorController;
        // Read on every request: a change of TWO_FACTOR.RATE_LIMIT applies without a restart
        const limit = routeRateLimit("two-factor", () => config.TWO_FACTOR.RATE_LIMIT);

        this.router.get(`${base}/status`, (req: Request, res: Response) =>
            controller().status(this.handler(req, res, "twoFactorStatus")));

        this.router.post(`${base}/setup`, limit, (req: Request, res: Response) =>
            controller().setup(this.handler(req, res, "twoFactorSetup")));

        this.router.post(`${base}/confirm`, limit, (req: Request, res: Response) =>
            controller().confirm(this.handler(req, res, "twoFactorConfirm")));

        this.router.post(`${base}/disable`, limit, (req: Request, res: Response) =>
            controller().disable(this.handler(req, res, "twoFactorDisable")));

        this.router.post(`${base}/verify`, limit, (req: Request, res: Response) =>
            controller().verify(this.handler(req, res, "twoFactorVerify")));

        this.router.post(`${base}/enroll`, limit, (req: Request, res: Response) =>
            controller().enroll(this.handler(req, res, "twoFactorEnroll")));

        this.router.post(`${base}/enroll/confirm`, limit, (req: Request, res: Response) =>
            controller().enrollConfirm(this.handler(req, res, "twoFactorEnrollConfirm")));
    }
}

export default TwoFactorRoutes;
