import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { newsStateOf } from "@TenshiJS/services/EmailServices/Newsletter";
import { AccountRuleError, AccountService, profileToResponse } from "@TenshiJS/builtin/user/services/AccountService";
import { EmailChangeService } from "@TenshiJS/builtin/user/services/EmailChangeService";
import { ACCOUNT_RULES } from "@TenshiJS/builtin/user/utils/AccountErrorRules";

/*
    The account of the logged-in user (routes in MeRoutes.ts): its profile and its password. Any JWT
    works, with no permission module (like the privacy and the preferences routes): the work is always
    on the user of the token. The controller reads the request and answers; AccountService has the rules.
*/
export default class MeController extends ActionController {

    constructor(private readonly accounts: AccountService = new AccountService(),
                private readonly emailChange: EmailChangeService = new EmailChangeService()) {
        super(User);
    }

    /** The profile as the client sees it, with whether the user gets the news. */
    private async profile(user: User) {
        return profileToResponse(user, await newsStateOf(user));
    }

    /** GET /me/profile */
    async getProfile(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.profile(await this.accounts.profileOf(jwt)), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** PUT /me/profile { first_name?, last_name?, phone_number?, language?, profile_picture_url? } */
    async updateProfile(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.profile(await this.accounts.updateProfile(reqHandler, jwt, reqHandler.getRequest().body)), ConstHTTPRequest.UPDATE_SUCCESS));
    }

    /** POST /me/password { current_password, new_password } */
    async changePassword(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            await this.accounts.changePassword(reqHandler, jwt, reqHandler.getRequest().body);
            return httpExec.successAction(null, ConstMessagesJson.PASSWORD_CHANGED);
        });
    }

    /** POST /me/email { new_email, current_password }: starts the change; the email changes when the link of the new address is opened. */
    async requestEmailChange(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const pending = await this.emailChange.request(reqHandler, jwt, reqHandler.getRequest().body);
            return httpExec.successAction({ pending_email: pending }, ConstMessagesJson.EMAIL_CHANGE_REQUESTED);
        });
    }

    /** DELETE /me/email: cancels the pending email change (the same answer when there is none). */
    async cancelEmailChange(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            await this.emailChange.cancel(reqHandler, jwt);
            return httpExec.successAction({ pending_email: null }, ConstMessagesJson.EMAIL_CHANGE_CANCELED);
        });
    }

    /** GET /me/email/confirm/:token: the link  of the email (public: the token is the proof). */
    async confirmEmailChange(reqHandler: RequestHandler): Promise<any> {
        try {
            await this.emailChange.confirm(reqHandler, reqHandler.getRequest().params?.token);
            return this.httpExec(reqHandler).successAction(null, ConstMessagesJson.EMAIL_CHANGED);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        // A locked account that opens by itself says when (Retry-After), like the login
        if (error instanceof AccountRuleError && error.retryAfterSeconds !== null) {
            reqHandler.getResponse().setHeader("Retry-After", String(error.retryAfterSeconds));
        }
        return this.answerRules(reqHandler, error, ACCOUNT_RULES);
    }
}
