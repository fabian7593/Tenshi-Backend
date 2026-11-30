import { HttpAction, Validations } from "@TenshiJS/index";
import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import { User, UserRepository } from '@TenshiJS/builtin/email/index';
import { ConstHTTPRequest, ConstFunctions } from "@TenshiJS/consts/Const";
import { answerRuleErrorOrGeneral } from "@TenshiJS/errors/answerRuleError";
import { EmailMessage, UserEmailService } from "@TenshiJS/builtin/email/services/UserEmailService";
import { EMAIL_RULES } from "@TenshiJS/builtin/email/utils/EmailErrorRules";

/*
    Controller of the email routes (see EmailRoutes.ts): sends a message to a user or to the users that
    match some filters. It checks the request (role, filters, required fields), calls UserEmailService
    and answers; a refusal is an EmailRuleError answered by EMAIL_RULES.
*/

export default class EmailController extends GenericController{

    private readonly emails: UserEmailService;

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
