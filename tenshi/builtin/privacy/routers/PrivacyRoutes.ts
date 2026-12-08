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

        // What a consent is (one row of the history) and what the two grant routes expect: the type is one of PRIVACY.CONSENT_TYPES
        const consentInput = {
            type: "object", required: ["type", "version"],
            properties: {
                type: { type: "string", description: "One of PRIVACY.CONSENT_TYPES (GET /app/capabilities required_consents lists the ones a sign-up asks), for example terms, privacy or marketing" },
                version: { type: ["string", "integer"], maxLength: 50, description: "The version of the text that was accepted, up to 50 characters (a number is kept as text)" },
            },
        };
        const consent = {
            type: "object", required: ["type", "version", "granted_at", "revoked_at", "active"],
            properties: {
                type: { type: "string" }, version: { type: "string" }, granted_at: { type: "string", format: "date-time" },
                revoked_at: { type: ["string", "null"], format: "date-time" }, active: { type: "boolean", description: "false once it was revoked" },
            },
        };
        const consentExample = { type: "terms", version: "2026-01", granted_at: "2026-12-01T09:00:00.000Z", revoked_at: null, active: true };
        this.describe("post", `${base}/consents`, {
            summary: "Grant one consent",
            description: "Body { type, version }: type is one of PRIVACY.CONSENT_TYPES and version the text that was accepted (up to 50 characters). " +
                "A missing field answers 400 naming it; an unknown type, or a version that is empty or too long, answers 400. The answer is the consent.",
            body: consentInput, example: { type: "terms", version: "2026-01" },
            response: consent, responseExample: consentExample,
        });
        this.describe("post", `${base}/consents/batch`, {
            summary: "Grant several consents at once (all or none)",
            description: "Body { consents: [{ type, version }] }: at most 20, each as in POST /privacy/consents. All or none: an empty list, more than 20, or one with an unknown type or no version answers 400 and nothing is saved. " +
                "It is how a screen that asks the account to accept the new texts (GET /me/context consents_missing) answers with one call. The answer is the list of the consents granted.",
            body: { type: "object", required: ["consents"], properties: { consents: { type: "array", minItems: 1, maxItems: 20, items: consentInput, description: "The consents to grant (1 to 20)" } } },
            example: { consents: [{ type: "terms", version: "2026-01" }, { type: "privacy", version: "2026-01" }] },
            response: { type: "array", items: consent }, responseExample: [consentExample, { ...consentExample, type: "privacy" }],
        });
        this.describe("delete", `${base}/account`, {
            summary: "Erase my account",
            description: "Anonymizes the account and erases its data. It needs proof that the owner is the one asking: { password } (an account with a password), or { code } (the code of the authenticator app, or a recovery code, when 2FA is on). An account with no password (a social login only) needs a recent login instead and sends no body. A wrong proof answers 401 and counts for the lock of the account.",
            body: { type: "object", properties: { password: { type: "string", description: "The current password (an account with a password and no 2FA)" }, code: { type: "string", description: "The code of the authenticator app or a recovery code (2FA on)" } } },
            example: { password: "{{password}}" },        });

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
