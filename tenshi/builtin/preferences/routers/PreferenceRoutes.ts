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
        // The keys are the ones GET /me/preferences defines (the registry of the project grows with its own), so the body only says the shape
        this.describe("put", this.getRouterName(), {
            summary: "Change my preferences (only the keys sent)",
            description: "Send an object with at least one preference: { \"theme\": \"dark\" }. A key that is not defined is a 400 naming it, a value that does not fit the definition of its key is a 400, " +
                "and null puts the key back to its default. GET /me/preferences lists the keys with their type, values and default. The answer is every preference after the change.",
            body: { type: "object", minProperties: 1, additionalProperties: true, description: "key -> value of the preferences to change (the keys of GET /me/preferences definitions); null puts a key back to its default" },
            example: { theme: "dark" },
        });
        this.router.get(this.getRouterName(), (req: Request, res: Response) => controller().getMine(this.handler(req, res, "getPreferences")));
        this.router.put(this.getRouterName(), (req: Request, res: Response) => controller().updateMine(this.handler(req, res, "updatePreferences")));
        this.router.get("/features", (req: Request, res: Response) => controller().features(this.handler(req, res, "getFeatures")));
    }
}

export default PreferenceRoutes;
