import { getUrlParam } from "@TenshiJS/utils/generalUtils";

import { Request, Response, GenericRoutes,
         RequestHandler, RequestHandlerBuilder,
         FindManyOptions } from "@TenshiJS/modules/index";
import { EmailController } from '@TenshiJS/builtin/email/index';
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";

/**
 * The filters of send_email_all_users, from the query string (?gender=&country_code=&role=&first_name=&last_name=).
 * Only active accounts receive it. (Before 2.0 the filters used names that are not columns of users,
 * such as countryIsoCode or firstName, and a missing filter became "= NULL": the route always failed.)
 */
function recipientFilters(req: Request): FindManyOptions {
    const where: Record<string, unknown> = { account_status: AccountStatusEnum.Active, is_active_from_email: 1 };
    const filters: Array<[string, string]> = [
        ["gender", "gender"], ["country_code", "country_iso_code"], ["role", "role_code"],
        ["first_name", "first_name"], ["last_name", "last_name"],
    ];
    for (const [param, column] of filters) {
        const value = getUrlParam(param, req);
        if (value !== "") where[column] = value;
    }
    return { where };
}

class EmailRoutes extends GenericRoutes {
    constructor() {
        super(new EmailController(), "/email");
    }

    /**
     * Initializes the routes for the email module.
     *
     * @private
     */
    protected initializeRoutes() {
        // The links of the emails of news and the webhooks of the provider: public (no JWT, no API key; the signed token or the
        // signature is the proof). They go first: "/email/webhooks/x" is a POST of its own, never read as a send_email
        const controller = () => this.getController() as EmailController;
        const handler = (req: Request, res: Response, method: string): RequestHandler => new RequestHandlerBuilder(res, req).setMethod(method).build();
        const limit = routeRateLimit("email-delivery", () => ({ ENABLED: true, MAX_REQUESTS: 120, WINDOW_SECONDS: 60 }));
        this.router.get(`${this.getRouterName()}/unsubscribe/:token`, limit, (req: Request, res: Response) => controller().unsubscribeState(handler(req, res, "unsubscribeState")));
        this.router.post(`${this.getRouterName()}/unsubscribe/:token`, limit, (req: Request, res: Response) => controller().unsubscribe(handler(req, res, "unsubscribe")));
        this.router.post(`${this.getRouterName()}/resubscribe/:token`, limit, (req: Request, res: Response) => controller().resubscribe(handler(req, res, "resubscribe")));
        this.router.post(`${this.getRouterName()}/webhooks/:provider`, limit, (req: Request, res: Response) => controller().webhook(handler(req, res, "emailWebhook")));

        // What the routes of the links and the webhooks say about themselves (the OpenAPI document, Postman and the client show it)
        const state = { type: "object", properties: { email_status: { type: "string", enum: ["ok", "unsubscribed", "bounced", "complained"] }, subscribed: { type: "boolean" }, language: { type: ["string", "null"] } } };
        const stateExample = { email_status: "unsubscribed", subscribed: false, language: "en" };
        this.describe("get", `${this.getRouterName()}/unsubscribe/:token`, {
            summary: "The state of the news emails (the page of the link)",
            description: "Public (no JWT, no API key): the signed token of the link of an email of news is the proof. A browser gets a small page in the language of the user; with Accept: application/json it answers the state. It changes nothing, so a mail scanner that opens the link unsubscribes nobody. A token that is not ours answers 401 data { reason: \"link_invalid\" }.",
            response: state, responseExample: stateExample,
        });
        this.describe("post", `${this.getRouterName()}/unsubscribe/:token`, {
            noBody: true,
            summary: "Unsubscribe from the news emails in one click (RFC 8058)",
            description: "Public. What a mail client sends for the header List-Unsubscribe-Post: List-Unsubscribe=One-Click. \"ok\" becomes \"unsubscribed\"; \"bounced\" and \"complained\" are facts of the email provider and stay. A client that sends JSON gets JSON; a browser gets a page. The transactional emails (account and security) keep coming.",
            response: state, responseExample: stateExample,
        });
        this.describe("post", `${this.getRouterName()}/resubscribe/:token`, {
            noBody: true,
            summary: "Subscribe to the news emails again",
            description: "Public (the signed token is the proof). \"unsubscribed\" becomes \"ok\"; \"bounced\" and \"complained\" stay.",
            response: state, responseExample: { email_status: "ok", subscribed: true, language: "en" },
        });
        this.describe("post", `${this.getRouterName()}/webhooks/:provider`, {
            summary: "The webhook of the email provider (bounces and complaints)",
            description: "Public (no JWT, no API key): the signature of the provider is the proof, checked over the exact bytes of the body. \"resend\" is signed with Svix (headers svix-id, svix-timestamp, svix-signature; secret EMAIL.RESEND_WEBHOOK_SECRET). A permanent bounce makes the account \"bounced\" and a complaint \"complained\". 200 data { events, updated }; 401 data { reason: \"invalid_signature\" }; 400 data { reason: \"invalid_body\" }; 404 unknown provider; 503 without the secret. Another provider is added with registerEmailWebhookProvider.",
            body: { type: "object", properties: { type: { type: "string" }, data: { type: "object" } } },
            example: { type: "email.bounced", data: { to: ["owner@example.com"], bounce: { type: "Permanent" } } },
            response: { type: "object", properties: { events: { type: "integer" }, updated: { type: "integer" } } },
            responseExample: { events: 1, updated: 1 },
            headers: {
                "svix-id": { description: "The id of the message (Svix)", example: "msg_123" },
                "svix-timestamp": { description: "Unix seconds; at most 5 minutes old", example: "1700000000" },
                "svix-signature": { description: "v1,<base64 HMAC-SHA256 of id.timestamp.body>", example: "v1,signature" },
            },
        });
        // Route for sending a single email to a specific user
        this.router.post(`${this.getRouterName()}/send_email`, async (req: Request, res: Response) => {


            // List of required fields in the request body
            const requiredBodyList: Array<string> = [
                req.body.email,
                req.body.subject,
                req.body.body_message
            ];

            // Create a request handler object with the necessary data
            const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setMethod("sendEmail") // Set the method to be executed
                .setRequiredFiles(requiredBodyList, ["email", "subject", "body_message"]) // The values of the required fields, and their names
                .isValidateRole("SEND_MAIL") // Validate the role of the user
                .build(); // Build the request handler object

            // Execute the sendMail method of the EmailController with the request handler object
            (this.getController() as EmailController).sendMailController(requestHandler);
        });

        // Route for sending an email to every active user that matches the filters of the query
        this.router.post(`${this.getRouterName()}/send_email_all_users`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setMethod("send_email_all_users")
                .setRequiredFiles([req.body?.subject, req.body?.body_message], ["subject", "body_message"])
                .isValidateRole("SEND_MAIL")
                .isLogicalDelete()
                .setFilters(recipientFilters(req))
                .build();

            (this.getController() as EmailController).sendMailByFilters(requestHandler);
        });

        const subject = { type: "string", minLength: 1, description: "The subject line" };
        const bodyMessage = { type: "string", minLength: 1, description: "The text of the message" };
        this.describe("post", `${this.getRouterName()}/send_email`, {
            summary: "Send an email to the user with that address",
            body: { type: "object", required: ["email", "subject", "body_message"], properties: { email: { type: "string", format: "email" }, subject, body_message: bodyMessage } },
            example: { email: "owner@example.com", subject: "Welcome", body_message: "Thanks for joining." },
        });
        this.describe("post", `${this.getRouterName()}/send_email_all_users`, {
            summary: "Send an email to every active user that matches the filters of the query (gender, country_code, role, first_name, last_name)",
            body: { type: "object", required: ["subject", "body_message"], properties: { subject, body_message: bodyMessage } },
            example: { subject: "News", body_message: "We have a new plan." },
        });
    }

}
export default EmailRoutes;
