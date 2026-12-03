import { Request, Response, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CapabilitiesController from "@TenshiJS/builtin/auth/controllers/CapabilitiesController";

/**
 * GET /app/capabilities: what the backend offers (registration, confirmation of the email, password recovery, 2FA, the social
 * login providers, tenancy, the policy of sessions, news emails and the languages), for the screens that show before the sign-in.
 * Public (the API key is needed, a JWT is not: see SECURITY_ROUTES_WITHOUT_JWT) and kept for a few seconds.
 */
class CapabilitiesRoutes extends GenericRoutes {
    constructor() {
        super(new CapabilitiesController(), "/app");
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}/capabilities`, async (req: Request, res: Response) => {
            const handler = new RequestHandlerBuilder(res, req).setMethod("capabilities").build();
            (this.getController() as CapabilitiesController).get(handler);
        });

        this.describe("get", `${this.getRouterName()}/capabilities`, {
            summary: "What the backend offers (before the sign-in)",
            description: "Public: it needs the API key but no JWT. Every value comes from the configuration and the modules that are on, so a front end can show only what works: " +
                "registration (AUTH.REGISTRATION_ENABLED), require_email_confirmation (AUTH.REQUIRE_EMAIL_CONFIRMATION), password_recovery (the email provider sends or saves emails), " +
                "two_factor (TWO_FACTOR.ENCRYPTION_KEY is set), oauth_providers (the providers that are on and configured), tenancy (\"single\" or \"multi\"), " +
                "sessions (AUTH.SESSIONS), news_emails (the module email is on) and languages (the languages of the emails). It never has a secret, an address of the server or data of a user. " +
                "It is kept for 5 seconds (Cache-Control: public, max-age=5).",
            response: {
                type: "object",
                properties: {
                    registration: { type: "boolean" }, require_email_confirmation: { type: "boolean" }, password_recovery: { type: "boolean" },
                    two_factor: { type: "boolean" }, oauth_providers: { type: "array", items: { type: "string" } },
                    tenancy: { type: "string", enum: ["single", "multi"] },
                    sessions: { type: "object", properties: { max_per_user: { type: "integer", description: "0 = no limit" }, on_limit: { type: "string", enum: ["close_oldest", "refuse_new"] } } },
                    news_emails: { type: "boolean" }, languages: { type: "array", items: { type: "string" } },
                    notifications: {
                        type: "object",
                        description: "What a front end needs for the screens of the notifications",
                        properties: {
                            types: { type: "array", items: { type: "string" }, description: "NOTIFICATIONS.TYPES: the types a notification accepts" },
                            email_templates: { type: "array", items: { type: "string" }, description: "The emails of the catalog and the HTML templates of the project: the values of email_template" },
                            languages: { type: "array", items: { type: "string" }, description: "The languages the server has texts for" },
                        },
                    },
                },
            },
            responseExample: {
                registration: true, require_email_confirmation: true, password_recovery: true, two_factor: true,
                oauth_providers: ["github", "google"], tenancy: "single", sessions: { max_per_user: 0, on_limit: "close_oldest" },
                news_emails: true, languages: ["en", "es"],
                notifications: { types: ["GENERAL", "SYSTEM", "SECURITY", "BILLING"], email_templates: ["activeAccountPage", "confirmAccount"], languages: ["en", "es"] },
            },
        });
    }
}

export default CapabilitiesRoutes;