import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import PreferenceController from "@TenshiJS/builtin/preferences/controllers/PreferenceController";

/**
 * The settings of the logged-in user (JWT; its own data, no permission module):
 *
 *   GET /me/preferences                 its preferences (stored or default) and their definitions
 *   PUT /me/preferences { theme: "dark", notification_channels: { "WELCOME": ["in_app"] } }
 *   GET /features                       the feature flags on for it (FEATURE_FLAGS and its plan)
 */
class PreferenceRoutes extends GenericRoutes {
    constructor() {
        super(new PreferenceController(), "/me/preferences");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).build();
    }

    protected initializeRoutes() {
        const controller = () => this.getController() as PreferenceController;
        this.router.get(this.getRouterName(), (req: Request, res: Response) => controller().getMine(this.handler(req, res, "getPreferences")));
        this.router.put(this.getRouterName(), (req: Request, res: Response) => controller().updateMine(this.handler(req, res, "updatePreferences")));
        this.router.get("/features", (req: Request, res: Response) => controller().features(this.handler(req, res, "getFeatures")));
    }
}

export default PreferenceRoutes;
