import { HttpAction, Validations } from "@TenshiJS/index";
import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import { User, UserRepository } from '@TenshiJS/builtin/email/index';
import { ConstHTTPRequest, ConstFunctions, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { getMessage } from "@TenshiJS/utils/jsonUtils";
import { answerRuleErrorOrGeneral } from "@TenshiJS/errors/answerRuleError";
import { EmailMessage, EmailRuleError, UserEmailService } from "@TenshiJS/builtin/email/services/UserEmailService";
import { EMAIL_RULES } from "@TenshiJS/builtin/email/utils/EmailErrorRules";
import { EmailDeliveryService, SubscriptionState } from "@TenshiJS/builtin/email/services/EmailDeliveryService";
import { unsubscribePage } from "@TenshiJS/builtin/email/utils/UnsubscribePage";
import { requestLanguage } from "@TenshiJS/i18n/PersonLanguage";
import { EmailWebhookError } from "@TenshiJS/services/EmailServices/Webhooks/IEmailWebhookProvider";

/*
    Controller of the email routes (see EmailRoutes.ts): sends a message to a user or to the users that
    match some filters. It checks the request (role, filters, required fields), calls UserEmailService
    and answers; a refusal is an EmailRuleError answered by EMAIL_RULES.
*/

export default class EmailController extends GenericController{

    private readonly emails: UserEmailService;
    private readonly delivery = new EmailDeliveryService();

    constructor() {
        super(User, new UserRepository);
        this.emails = new UserEmailService(this.getRepository() as UserRepository);
    }

    /** The subject and the text of the body ({ subject, body_message }). */
    private messageOf(reqHandler: RequestHandler): EmailMessage {
        return { subject: reqHandler.getRequest().body.subject, body: reqHandler.getRequest().body.body_message };
    }

    /** The answer of an error: a rule of EMAIL_RULES, else a general error (500 with a reference). */
    private answerError(reqHandler: RequestHandler, httpExec: HttpAction, error: unknown): Promise<any> {
        return answerRuleErrorOrGeneral(httpExec, error, EMAIL_RULES, { method: reqHandler.getMethod(), controller: this.getControllerName() });
    }

    /**
     * The links of the emails of news (public: the signed token is the proof). A browser gets a small page (GET shows the state and
     * changes nothing, so a mail scanner that opens the link unsubscribes nobody); a client that sends JSON gets JSON.
     */
    private async answerLink(reqHandler: RequestHandler, work: (token: string) => Promise<SubscriptionState>): Promise<any> {
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;
        const req = reqHandler.getRequest();
        const token = String(req.params?.token ?? "");
        const wantsJson = req.method !== "GET" && (Boolean(req.is("application/json")) || String(req.headers.accept ?? "").includes("application/json"));
        try {
            const state = await work(token);
            return wantsJson ? httpExec.successAction(state, ConstMessagesJson.EMAIL_SUBSCRIPTION_STATE) : httpExec.getHtml(unsubscribePage(state, token));
        } catch (error) {
            if (!wantsJson && error instanceof EmailRuleError && error.code === "invalid_link") {
                reqHandler.getResponse().status(401);
                return httpExec.getHtml(unsubscribePage(null, token, requestLanguage(req.headers["accept-language"])));
            }
            return this.answerError(reqHandler, httpExec, error);
        }
    }

    /** GET /email/unsubscribe/:token: the page (or the state as JSON with Accept: application/json). */
    async unsubscribeState(reqHandler: RequestHandler): Promise<any> {
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;
        const req = reqHandler.getRequest();
        if (!String(req.headers.accept ?? "").includes("application/json")) {
            return this.answerLink(reqHandler, token => this.delivery.stateOfLink(token));
        }
        try {
            return httpExec.successAction(await this.delivery.stateOfLink(String(req.params?.token ?? "")), ConstMessagesJson.EMAIL_SUBSCRIPTION_STATE);
        } catch (error) {
            return this.answerError(reqHandler, httpExec, error);
        }
    }

    /** POST /email/unsubscribe/:token: one click (RFC 8058, body List-Unsubscribe=One-Click). */
    async unsubscribe(reqHandler: RequestHandler): Promise<any> {
        return this.answerLink(reqHandler, token => this.delivery.unsubscribe(token));
    }

    /** POST /email/resubscribe/:token */
    async resubscribe(reqHandler: RequestHandler): Promise<any> {
        return this.answerLink(reqHandler, token => this.delivery.resubscribe(token));
    }

    /** POST /email/webhooks/:provider: bounces and complaints of the email provider (the signature is the proof). */
    async webhook(reqHandler: RequestHandler): Promise<any> {
        const httpExec: HttpAction = reqHandler.getResponse().locals.httpExec;
        try {
            const req = reqHandler.getRequest();
            const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
            const result = await this.delivery.receiveWebhook(String(req.params?.provider ?? ""), { rawBody, headers: req.headers });
            return httpExec.successAction(result, ConstMessagesJson.EMAIL_WEBHOOK_RECEIVED);
        } catch (error) {
            if (error instanceof EmailWebhookError) {
                const answers: Record<string, [string, string, string | null]> = {
                    unknown_provider: [ConstStatusJson.NOT_FOUND, ConstMessagesJson.EMAIL_WEBHOOK_UNKNOWN, null],
                    not_configured: [ConstStatusJson.SERVICE_UNAVAILABLE, ConstMessagesJson.EMAIL_WEBHOOK_NOT_CONFIGURED, null],
                    invalid_signature: [ConstStatusJson.UNAUTHORIZED, ConstMessagesJson.EMAIL_WEBHOOK_INVALID, "invalid_signature"],
                    invalid_body: [ConstStatusJson.VALIDATIONS, ConstMessagesJson.EMAIL_WEBHOOK_INVALID, "invalid_body"],
                };
                const [status, key, reason] = answers[error.code];
                return reason === null ? httpExec.dynamicError(status, key)
                    : httpExec.dynamicErrorMessageDirectly(status, getMessage(key), { reason });
            }
            return this.answerError(reqHandler, httpExec, error);
        }
    }

    /** POST /email/send_email { email, subject, body_message }: a message to the user with that email. */
    async sendMailController(reqHandler: RequestHandler) : Promise<any> {
        return this.getService().insertService(reqHandler, async (_jwtData, httpExec) => {
            const email = reqHandler.getRequest().body.email;
            const message = this.messageOf(reqHandler);
            try {
                await this.emails.sendToUser(email, message);
                return httpExec.successAction(null, ConstHTTPRequest.SEND_MAIL_SUCCESS);
            } catch (error) {
                return this.answerError(reqHandler, httpExec, error);
            }
        });
    }

    /** POST /email/send_email_all_users?<filters> { subject, body_message }: a message to every user that matches. */
    async sendMailByFilters(reqHandler: RequestHandler): Promise<any> {
        const httpExec : HttpAction = reqHandler.getResponse().locals.httpExec;
        try {
            const validation : Validations = reqHandler.getResponse().locals.validation;
            const jwtData : JWTObject = reqHandler.getResponse().locals.jwtData;

            // Validate role (first: a request without permission learns nothing else)
            if (await this.validateRole(reqHandler, jwtData?.role, ConstFunctions.CREATE, httpExec) !== true) { return; }
            // Filters are required: a message to every user needs at least one
            if (this.validateHaveFilters(reqHandler, httpExec) !== true) { return; }
            if (!this.validateRequiredFields(reqHandler, validation)) { return; }

            const result = await this.emails.sendToMatching(reqHandler.getLogicalDelete(), reqHandler.getFilters(), this.messageOf(reqHandler));
            return httpExec.successAction(result, ConstHTTPRequest.SEND_MAIL_SUCCESS);
        } catch (error) {
            return this.answerError(reqHandler, httpExec, error);
        }
    }
}
