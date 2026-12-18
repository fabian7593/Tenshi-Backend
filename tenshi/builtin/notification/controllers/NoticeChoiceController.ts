import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { UserPreference } from "@TenshiJS/entity/UserPreference";
import { NOTICE_CHOICE_RULES, NoticeChoiceService } from "@TenshiJS/builtin/notification/services/NoticeChoiceService";

/** 3.2.1: which notices the person who calls receives (its own data: no permission module, as its preferences). */
export default class NoticeChoiceController extends ActionController {

    constructor(private readonly choices: NoticeChoiceService = new NoticeChoiceService()) {
        super(UserPreference);
    }

    /** GET /me/notices -> { topics: [{ key, name, description, email, in_app }] } */
    async getMine(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction({ topics: await this.choices.list(viewer.userId, this.textLanguage(reqHandler)) }, ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** PUT /me/notices { topics: { payments: { email: false } } } -> every topic after the change */
    async updateMine(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            await this.choices.save(viewer.userId, reqHandler.getRequest().body?.topics);
            return httpExec.successAction({ topics: await this.choices.list(viewer.userId, this.textLanguage(reqHandler)) }, "PREFERENCES_UPDATED");
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, NOTICE_CHOICE_RULES);
    }
}
