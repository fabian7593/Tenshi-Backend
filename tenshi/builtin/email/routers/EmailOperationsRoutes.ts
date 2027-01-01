import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import EmailOperationsController from "@TenshiJS/builtin/email/controllers/EmailOperationsController";
import { LIMITS } from "@TenshiJS/builtin/email/services/AnnouncementService";

/** Who sees whether email works, sends the test email and the announcements: the people of the platform who send emails. */
export const EMAIL_OPERATIONS_PERMISSION = "send_mail.create";

/**
 * Phase 4, step 6: the Email screen of the super admin (permission send_mail.create, of the platform: the admin of a company
 * never holds it).
 *
 *   GET  /email/settings                        whether email works: the provider, its state, the sender, what was sent
 *   POST /email/test                            a test email to my own address, now
 *   GET  /email/announcements                   the announcements sent, the newest first
 *   GET  /email/announcements/audiences         what an announcement can be sent to (the plans, the companies)
 *   POST /email/announcements/preview           how many people get it, and the email in each language
 *   POST /email/announcements/send              sends it through the queue (audited)
 */
class EmailOperationsRoutes extends GenericRoutes {
    constructor() {
        super(new EmailOperationsController(), "/email");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(EMAIL_OPERATIONS_PERMISSION).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as EmailOperationsController;
        // A test email or an announcement is a send: a few a minute are plenty
        const sends = routeRateLimit("email-operations", () => ({ ENABLED: true, MAX_REQUESTS: 10, WINDOW_SECONDS: 60 }));

        this.router.get(`${base}/settings`, (req: Request, res: Response) => controller().settings(this.handler(req, res, "getEmailSettings")));
        this.router.post(`${base}/test`, sends, (req: Request, res: Response) => controller().test(this.handler(req, res, "sendTestEmail")));
        this.router.get(`${base}/announcements`, (req: Request, res: Response) => controller().list(this.handler(req, res, "listAnnouncements")));
        this.router.get(`${base}/announcements/audiences`, (req: Request, res: Response) => controller().audiences(this.handler(req, res, "announcementAudiences")));
        this.router.post(`${base}/announcements/preview`, (req: Request, res: Response) => controller().preview(this.handler(req, res, "previewAnnouncement")));
        this.router.post(`${base}/announcements/send`, sends, (req: Request, res: Response) => controller().send(this.handler(req, res, "sendAnnouncement")));

        const languages = ["en", "es", "pt-BR", "zh-CN", "ja"];
        const audience = {
            type: "object", required: ["kind"], properties: {
                kind: { type: "string", enum: ["everyone", "plans", "companies"] },
                ids: { type: "array", maxItems: LIMITS.IDS, items: { type: "string" }, description: "The plan codes (plans) or the company ids (companies); empty for everyone" },
            },
        };
        const texts = {
            type: "object", minProperties: 1, description: "One text per language that is on (PREFERENCES.LANGUAGES)",
            additionalProperties: {
                type: "object", required: ["subject", "body"], properties: {
                    subject: { type: "string", minLength: 1, maxLength: LIMITS.SUBJECT },
                    body: { type: "string", minLength: 1, maxLength: LIMITS.BODY, description: "Plain text; a blank line starts a new paragraph" },
                },
            },
        };
        const bodyExample = {
            audience: { kind: "plans", ids: ["pro"] },
            texts: { en: { subject: "What is new this month", body: "Reports by week are here." }, es: { subject: "Novedades del mes", body: "Ya están los reportes por semana." } },
        };
        const count = {
            matching: { type: "integer", description: "The people of the audience with an active account" },
            recipients: { type: "integer", description: "The ones that get it" },
            unsubscribed: { type: "integer", description: "Left out: they unsubscribed from the news, or their address bounced or complained" },
            without_consent: { type: "integer", description: "Left out: they did not say yes to the news (0 when the application does not ask: EMAIL.NEWSLETTER and EMAIL.ANNOUNCEMENT_CONSENT)" },
            by_language: { type: "array", items: { type: "object", properties: { language: { type: "string", enum: languages }, people: { type: "integer" } } } },
        };
        const announcement = {
            type: "object", properties: {
                id: { type: "integer" }, subject: { type: "string", description: "The subject in the default language" },
                languages: { type: "array", items: { type: "string" } },
                audience: { type: "string", enum: ["everyone", "plans", "companies"] }, audience_ids: { type: "array", items: { type: "string" } },
                status: { type: "string", enum: ["queued", "sending", "sent", "failed"] },
                recipients: { type: "integer" }, sent: { type: "integer" },
                created_date: { type: "string", format: "date-time" }, finished_date: { type: ["string", "null"], format: "date-time" },
            },
        };
        const announcementExample = {
            id: 3, subject: "What is new this month", languages: ["en", "es"], audience: "plans", audience_ids: ["pro"], status: "queued",
            recipients: 120, sent: 0, created_date: "2026-12-20T15:00:00.000Z", finished_date: null,
        };

        this.describe("get", `${base}/settings`, {
            summary: "Whether email works (for the Email screen of the super admin)",
            description: "Never a secret. state: connected (a provider with its settings: emails go out), not_configured (the provider lacks a host or a key: nothing " +
                "goes out), log (EMAIL.PROVIDER \"log\": nothing goes out on purpose) or outbox (saved in a folder, development only). since_start counts what this " +
                "process sent, failed and did not send (an address that unsubscribed or bounced). people.subscribed is who gets the news today; the others count the addresses that do not. newsletter: EMAIL.NEWSLETTER.ENABLED, only who said yes gets them (announcement_consent is the consent it needs).",
            response: {
                type: "object", properties: {
                    provider: { type: "string", enum: ["smtp", "brevo", "resend", "log", "outbox", "custom"] },
                    state: { type: "string", enum: ["connected", "not_configured", "log", "outbox"] },
                    from: { type: "string" }, queue: { type: "boolean" }, tracks_bounces: { type: "boolean" },
                    announcement_consent: { type: ["string", "null"] }, newsletter: { type: "boolean" },
                    since_start: { type: "object", properties: { sent: { type: "integer" }, failed: { type: "integer" }, not_sent: { type: "integer" } } },
                    people: { type: "object", properties: { subscribed: { type: "integer" }, unsubscribed: { type: "integer" }, bounced: { type: "integer" }, complained: { type: "integer" } } },
                },
            },
            responseExample: {
                provider: "resend", state: "connected", from: "no-reply@example.com", queue: true, tracks_bounces: true, announcement_consent: "marketing", newsletter: true,
                since_start: { sent: 120, failed: 0, not_sent: 3 }, people: { subscribed: 120, unsubscribed: 15, bounced: 2, complained: 0 },
            },
        });
        this.describe("post", `${base}/test`, {
            noBody: true,
            summary: "Send a test email to my own address",
            description: "Sent now (never through the queue), in my language. sent false: the provider refused it (the log of the server says why). With state log or " +
                "outbox nothing leaves the server. At most 10 sends a minute (with the announcements).",
            response: { type: "object", properties: { sent: { type: "boolean" }, to: { type: "string" }, state: { type: "string", enum: ["connected", "not_configured", "log", "outbox"] } } },
            responseExample: { sent: true, to: "owner@example.com", state: "connected" },
        });
        this.describe("get", `${base}/announcements`, {
            summary: "The announcements sent, the newest first",
            paged: true,
            response: { type: "array", items: announcement },
            responseExample: [announcementExample],
        });
        this.describe("get", `${base}/announcements/audiences`, {
            summary: "What an announcement can be sent to",
            description: "kinds: everyone, plans (with the module billing) and companies (with companies). plans: every plan with its name in the language of " +
                "Accept-Language. companies: up to 20, by name (?company= searches the name).",
            response: {
                type: "object", properties: {
                    kinds: { type: "array", items: { type: "string", enum: ["everyone", "plans", "companies"] } },
                    plans: { type: "array", items: { type: "object", properties: { code: { type: "string" }, name: { type: "string" } } } },
                    companies: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } } },
                },
            },
            responseExample: { kinds: ["everyone", "plans", "companies"], plans: [{ code: "pro", name: "Pro" }], companies: [{ id: "6f1c2b9e-1b7a-4c47-9a53-3f1c9d1e2a10", name: "A restaurant" }] },
        });
        this.describe("post", `${base}/announcements/preview`, {
            summary: "How many people get an announcement, and the email in each language",
            description: "Changes nothing. The news rules apply: who unsubscribed, bounced or complained is left out, and with EMAIL.NEWSLETTER on (or EMAIL.ANNOUNCEMENT_CONSENT) who did not give " +
                "it. by_language: how many get each text (a person whose language has no text gets the default language, else the first one written). previews: " +
                "the email of each language as I would get it (html and plain text). 400 data { reason: \"invalid_texts\" | \"invalid_audience\" }.",
            body: { type: "object", required: ["audience", "texts"], properties: { audience, texts } },
            example: bodyExample,
            response: {
                type: "object", properties: {
                    ...count,
                    previews: { type: "array", items: { type: "object", properties: { language: { type: "string" }, subject: { type: "string" }, html: { type: "string" }, text: { type: "string" } } } },
                },
            },
            responseExample: {
                matching: 135, recipients: 120, unsubscribed: 15, without_consent: 0, by_language: [{ language: "en", people: 80 }, { language: "es", people: 40 }],
                previews: [{ language: "en", subject: "What is new this month", html: "<!DOCTYPE html>...", text: "What is new this month\n\nReports by week are here." }],
            },
        });
        this.describe("post", `${base}/announcements/send`, {
            summary: "Send an announcement (through the queue)",
            description: "Saved and handed to the queue (job email.announcement; sent at once when the module queue is off), one email per person in their " +
                "language, with the one-click unsubscribe. The audience is read again when it is sent: who unsubscribed in between is left out. A retry " +
                "continues where it stopped, so nobody gets it twice. Audited (email.announcement_sent). 409 data { reason: \"no_recipients\" } when nobody would get it.",
            body: { type: "object", required: ["audience", "texts"], properties: { audience, texts } },
            example: bodyExample,
            response: announcement,
            responseExample: announcementExample,
        });
    }
}

export default EmailOperationsRoutes;
