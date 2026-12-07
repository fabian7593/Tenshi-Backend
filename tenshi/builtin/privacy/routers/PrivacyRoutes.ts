import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import PrivacyController from "@TenshiJS/builtin/privacy/controllers/PrivacyController";

/**
 * Privacy of the logged-in user (JWT; no role module: each user only reaches their own data).
 *
 *   GET    /privacy/consents             the history of the consents
 *   POST   /privacy/consents             { type, version }   grants one (PRIVACY.CONSENT_TYPES)
 *   POST   /privacy/consents/batch       { consents: [{ type, version }] }   grants up to 20 at once, all or none
 *   DELETE /privacy/consents/:type       revokes the active consents of that type
 *   GET    /privacy/export               every personal data, as a JSON download
 *   DELETE /privacy/account              { password } or { code }   anonymizes and erases the account
 */
class PrivacyRoutes extends GenericRoutes {
    constructor() {
        super(new PrivacyController(), "/privacy");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as PrivacyController;

        this.router.get(`${base}/consents`, (req: Request, res: Response) =>
            controller().listConsents(this.handler(req, res, "listConsents")));

        this.router.post(`${base}/consents`, (req: Request, res: Response) =>
            controller().grantConsent(this.handler(req, res, "grantConsent")));

        this.router.post(`${base}/consents/batch`, (req: Request, res: Response) =>
            controller().grantConsents(this.handler(req, res, "grantConsents")));

        this.router.delete(`${base}/consents/:type`, (req: Request, res: Response) =>
            controller().revokeConsent(this.handler(req, res, "revokeConsent")));

        this.router.get(`${base}/export`, (req: Request, res: Response) =>
            controller().exportData(this.handler(req, res, "exportPersonalData")));

        this.router.delete(`${base}/account`, (req: Request, res: Response) =>
            controller().deleteAccount(this.handler(req, res, "deleteAccount")));
    }
}

export default PrivacyRoutes;
