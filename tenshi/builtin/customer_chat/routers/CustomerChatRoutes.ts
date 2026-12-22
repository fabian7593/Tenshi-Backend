import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import CustomerChatController, { EMBED_ORIGIN_HEADER, VISITOR_SESSION_HEADER } from "@TenshiJS/builtin/customer_chat/controllers/CustomerChatController";

/*
    The routes of the chat for the customers (spec 130, 5.10), with what each one reads and answers for the OpenAPI. The list is over
    the class, below.
*/

const DATE = "2026-12-20T15:04:05.000Z";
const SETTINGS_BODY = {
    type: "object",
    properties: {
        enabled: { type: "boolean", description: "The chat answers visitors (default false). Turning it on needs a plan that includes it (402 not_in_plan)" },
        greeting: { type: ["string", "null"], maxLength: 300, description: "The first message a visitor reads (null: the one of the web, in the language of the visitor)" },
        color: { type: ["string", "null"], pattern: "^#[0-9a-fA-F]{6}$", description: "The color of the button and the header (null: the one of the brand)" },
        sources: { type: "string", enum: ["all", "chosen"], description: "all: every source of the company; chosen: only source_ids" },
        source_ids: { type: "array", items: { type: "integer" }, maxItems: 200, description: "The documents of the sources of the company it may read (sources chosen)" },
        origins: { type: "array", items: { type: "string" }, description: "The websites where it may open (https://www.example.com; at most CUSTOMER_CHAT.MAX_ORIGINS)" },
        hosted_page: { type: "boolean", description: "Its own page on the domain of the application also answers (default true): for a company without a website" },
        monthly_limit: { type: ["integer", "null"], minimum: 1, description: "The conversations a month the company allows itself (null: as many as the plan)" },
    },
};
const SETTINGS_EXAMPLE = {
    enabled: true, greeting: "Hi! Ask me about our menu and our hours.", color: "#0f766e", sources: "chosen", source_ids: [12, 15],
    origins: ["https://www.example.com"], hosted_page: true, monthly_limit: 500,
};
const VIEW = {
    state: "on", settings: { ...SETTINGS_EXAMPLE, public_key: "cc_Q2hhdEZvckN1c3RvbWVyc0V4YW1wbGUx", updated_date: DATE },
    usage: { used: 41, limit: 500, plan_limit: 1000, resets_at: "2027-01-01T00:00:00.000Z" },
    files: [{ id: 12, name: "Menu.pdf", ready: true }, { id: 15, name: "Hours and address", ready: true }],
    seen: [{ website: "https://www.example.com", allowed: true, last_date: DATE }],
    limits: { max_message_chars: 500, max_origins: 10, keep_days: 90 },
};
const SUMMARY = {
    id: "5b0e8f6c-3a1d-4c2e-9f7a-2d4b6c8e0a12", created_date: DATE, last_date: DATE, language: "es", place: "website", website: "https://www.example.com",
    messages: 2, email_left: true, preview: "Do you have gluten-free dishes?", credits: 6,
};
const SESSION_HEADER = { [VISITOR_SESSION_HEADER]: { required: false, description: "The token of the browser of the visitor (from the first answer)", schema: { type: "string" } } };
const EMBED_HEADER = {
    [EMBED_ORIGIN_HEADER]: {
        required: false, schema: { type: "string" },
        description: "The website the visitor is on (\"https://www.example.com\", or \"hosted\" for the page of its own). Only the web sends it, with its API key; a browser sends Origin",
    },
};

/**
 * Spec 130 (5.10), the chat for the customers of each company (module customer_chat).
 *
 * The company (JWT; in a company it needs ai.customer_chat, in single mode each account has its own):
 *   GET    /customer-chat                        the settings, whether the plan includes it, the use of the month, the files it may read
 *   PUT    /customer-chat                        the settings again
 *   POST   /customer-chat/key                    a new public key (the pasted line with the old one stops working)
 *   GET    /customer-chat/conversations          the conversations of its visitors, the last first
 *   GET    /customer-chat/conversations/:id      one, with its messages and the email the visitor left
 *   DELETE /customer-chat/conversations/:id
 *
 * The visitors (public: no JWT, no API key; the public key, its websites and the limits):
 *   GET    /customer-chat/public/:key            what the widget needs to open
 *   POST   /customer-chat/public/:key/opened     the web says on which website the line was opened
 *   GET    /customer-chat/public/:key/messages   the conversation of the browser (header x-visitor-session)
 *   POST   /customer-chat/public/:key/messages   { session, message, language }
 *   POST   /customer-chat/public/:key/email      { session, email }
 */
export default class CustomerChatRoutes extends GenericRoutes {
    constructor() {
        super(new CustomerChatController(), "/customer-chat");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as CustomerChatController;
        // Per address, on top of SERVER.RATE_LIMIT (the limit per visitor is counted inside, with its token)
        const perAddress = routeRateLimit("customer-chat", () => config.CUSTOMER_CHAT.RATE_LIMIT.ADDRESS);
        const company = "In a company it needs ai.customer_chat (the owner and the admins); in single mode each account has its own chat.";

        this.router.get(base, (req: Request, res: Response) => controller().getSettings(this.handler(req, res, "getCustomerChat")));
        this.describe("get", base, {
            summary: "The chat for the customers of the company",
            description: `Spec 130 (5.10): state on, off or not_in_plan (the plan of the company does not include it: nothing shows to visitors). settings.public_key is null until the first save. ` +
                `usage: the conversations of this month (UTC) and the lower of the limit of the plan and the one of the company. files: the sources it may read. ` +
                `seen: the websites that opened its line in the last 30 days (allowed false: it is not in origins, so the chat does not show there). ${company}`,
            errors: [403, 409], responseExample: VIEW,
        });

        this.router.put(base, (req: Request, res: Response) => controller().putSettings(this.handler(req, res, "putCustomerChat")));
        this.describe("put", base, {
            summary: "Set up the chat for the customers",
            description: `The whole settings again (a field it does not send takes its default). 400 with the field that is not valid; 402 not_in_plan to turn it on when the plan does not include it. ${company}`,
            body: SETTINGS_BODY, example: SETTINGS_EXAMPLE, errors: [400, 402, 403, 409], responseExample: VIEW,
        });

        this.router.post(`${base}/key`, (req: Request, res: Response) => controller().rotateKey(this.handler(req, res, "rotateCustomerChatKey")));
        this.describe("post", `${base}/key`, {
            summary: "A new public key for the chat",
            description: `The line pasted on the website with the old key stops working: paste the new one. 409 not_set_up before the first save. ${company}`,
            noBody: true, errors: [403, 409], responseExample: VIEW,
        });

        this.router.get(`${base}/conversations`, (req: Request, res: Response) => controller().getConversations(this.handler(req, res, "getCustomerChatConversations")));
        this.describe("get", `${base}/conversations`, {
            summary: "The conversations of the visitors",
            description: `The last first (page, size up to 50). place: website or page (its own page). ${company}`,
            paged: true, errors: [403, 409], responseExample: [SUMMARY],
        });

        this.router.get(`${base}/conversations/:id`, (req: Request, res: Response) => controller().getConversation(this.handler(req, res, "getCustomerChatConversation")));
        this.describe("get", `${base}/conversations/:id`, {
            summary: "One conversation of a visitor",
            description: `With its messages (role visitor or assistant; kind question, answer, unknown, out_of_bounds, unavailable or limit) and the email the visitor left. 404 when it is not of this company. ${company}`,
            errors: [403, 404, 409],
            responseExample: {
                ...SUMMARY, email: "visitor@example.com", email_date: DATE,
                messages: [
                    { role: "visitor", kind: "question", content: "Do you have gluten-free dishes?", created_date: DATE },
                    { role: "assistant", kind: "unknown", content: "", created_date: DATE },
                ],
            },
        });

        this.router.delete(`${base}/conversations/:id`, (req: Request, res: Response) => controller().deleteConversation(this.handler(req, res, "deleteCustomerChatConversation")));
        this.describe("delete", `${base}/conversations/:id`, {
            summary: "Delete a conversation of a visitor", description: `With its messages, for good. 404 when it is not of this company. ${company}`,
            errors: [403, 404, 409], responseExample: { id: SUMMARY.id, deleted: true },
        });

        this.router.get(`${base}/public/:key`, (req: Request, res: Response) => controller().publicConfig(this.handler(req, res, "getCustomerChatPublic")));
        this.describe("get", `${base}/public/:key`, {
            summary: "What the chat of a company needs to open (public)",
            description: "No JWT, no API key: the public key of the company. 404 when the key does not exist, the chat is off or the plan does not include it (the same answer for all). " +
                "origins: the websites where it may open (the web puts them in the frame-ancestors of the page).",
            errors: [404],
            responseExample: { name: "Example Restaurant", greeting: SETTINGS_EXAMPLE.greeting, color: "#0f766e", max_message_chars: 500, hosted_page: true, origins: ["https://www.example.com"] },
        });

        // Its own count: the pages a visitor reads never use up the messages they may send
        const perOpening = routeRateLimit("customer-chat-opened", () => config.CUSTOMER_CHAT.RATE_LIMIT.ADDRESS);
        this.router.post(`${base}/public/:key/opened`, perOpening, (req: Request, res: Response) => controller().publicOpened(this.handler(req, res, "openedCustomerChatPublic")));
        this.describe("post", `${base}/public/:key/opened`, {
            summary: "The web says on which website the line of a company was opened (public)",
            description: "Only with the API key of the web: without it nothing is noted. The answer is always the same, also for a key that does not exist, so it tells nothing about the companies. " +
                "The company reads it in seen (GET /customer-chat): its line is on the website, or the address is missing in its list. It reads no body: the website is the header.",
            headers: EMBED_HEADER, noBody: true, errors: [429], responseExample: { received: true },
        });

        this.router.get(`${base}/public/:key/messages`, perAddress, (req: Request, res: Response) => controller().publicHistory(this.handler(req, res, "getCustomerChatPublicMessages")));
        this.describe("get", `${base}/public/:key/messages`, {
            summary: "The conversation of a visitor (public)",
            description: "The messages of the conversation of the token of the browser, to show it again after a reload. 403 origin_not_allowed from a website the company did not list.",
            headers: { ...SESSION_HEADER, ...EMBED_HEADER }, errors: [403, 404, 429],
            responseExample: { messages: [{ role: "visitor", kind: "question", content: "Do you have gluten-free dishes?", created_date: DATE }], email_left: false },
        });

        this.router.post(`${base}/public/:key/messages`, perAddress, (req: Request, res: Response) => controller().publicAsk(this.handler(req, res, "askCustomerChat")));
        this.describe("post", `${base}/public/:key/messages`, {
            summary: "A visitor asks the chat of a company (public)",
            description: "It answers only from the sources the company chose, with its rules always on, and charges the credits of the company. kind: answer, unknown (the sources do not say it), " +
                "out_of_bounds (the rules: answer is their message), unavailable (no month left or no credits: nothing charged) or limit (the conversation is full). offer_email: show the field " +
                "to leave an email. session: the token the browser keeps (send it back). 400 message too_long; 403 origin_not_allowed; 429 too_many (per visitor and per address).",
            headers: EMBED_HEADER,
            body: {
                type: "object", required: ["message"],
                properties: {
                    session: { type: ["string", "null"], description: "The token of the first answer (null the first time)" },
                    message: { type: "string", description: "At most CUSTOMER_CHAT.MAX_MESSAGE_CHARS characters; no files" },
                    language: { type: "string", enum: ["en", "es", "pt-BR", "zh-CN", "ja"], description: "The language of the browser of the visitor (default Accept-Language)" },
                },
            },
            example: { session: null, message: "Do you have gluten-free dishes?", language: "en" },
            errors: [400, 403, 404, 429],
            responseExample: { session: "Wm9vX2V4YW1wbGVfdG9rZW5fb2ZfYV92aXNpdG9yXzEyMzQ1Njc4", kind: "answer", answer: "Yes: the risotto and the grilled fish are gluten-free.", offer_email: false, email_left: false },
        });

        this.router.post(`${base}/public/:key/email`, perAddress, (req: Request, res: Response) => controller().publicEmail(this.handler(req, res, "leaveCustomerChatEmail")));
        this.describe("post", `${base}/public/:key/email`, {
            summary: "A visitor leaves an email to be written to (public)",
            description: "The company is told the first time (the bell and an email to who manages the chat) and the event customer_chat.message_left goes to its webhooks (never the email). " +
                "404 no_conversation without a session.",
            headers: EMBED_HEADER,
            body: { type: "object", required: ["session", "email"], properties: { session: { type: "string" }, email: { type: "string", maxLength: 254 } } },
            example: { session: "Wm9vX2V4YW1wbGVfdG9rZW5fb2ZfYV92aXNpdG9yXzEyMzQ1Njc4", email: "visitor@example.com" },
            errors: [400, 403, 404, 429], responseExample: { saved: true },
        });
    }
}
