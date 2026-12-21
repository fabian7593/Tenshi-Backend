import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { EmailAnnouncement } from "@TenshiJS/entity/EmailAnnouncement";
import { pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { AnnouncementService, readAudience, readTexts } from "@TenshiJS/builtin/email/services/AnnouncementService";
import { EmailStatusService } from "@TenshiJS/builtin/email/services/EmailStatusService";
import { ANNOUNCEMENT_RULES } from "@TenshiJS/builtin/email/utils/AnnouncementErrorRules";

/*
    Phase 4, step 6 (see EmailOperationsRoutes.ts): the Email screen of the super admin. Whether email works, a test email to
    one's own address, and the announcements (who gets them, a preview in each language, the send through the queue).
*/
export default class EmailOperationsController extends ActionController {

    constructor(
        private readonly status: EmailStatusService = new EmailStatusService(),
        private readonly announcements: AnnouncementService = new AnnouncementService(),
    ) {
        super(EmailAnnouncement);
    }

    /** GET /email/settings */
    async settings(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) =>
            httpExec.successAction(await this.status.settings(), ConstHTTPRequest.GET_BY_ID_SUCCESS));
    }

    /** POST /email/test: the test email to the address of who asks. */
    async test(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction(await this.status.sendTest(viewer.userId), ConstHTTPRequest.SEND_MAIL_SUCCESS));
    }

    /** GET /email/announcements?page=&size= */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.announcements.list(page, size);
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /email/announcements/audiences?company= */
    async audiences(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) =>
            httpExec.successAction(await this.announcements.audiences(this.textLanguage(reqHandler), textQuery(reqHandler.getRequest().query.company, 100)),
                ConstHTTPRequest.GET_ALL_SUCCESS));
    }

    /** POST /email/announcements/preview { audience, texts } */
    async preview(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const body = reqHandler.getRequest().body ?? {};
            const texts = readTexts(body.texts);
            return httpExec.successAction(await this.announcements.preview(viewer.userId, readAudience(body.audience), texts), ConstHTTPRequest.GET_BY_ID_SUCCESS);
        });
    }

    /** POST /email/announcements/send { audience, texts }: saved and handed to the queue (audited). */
    async send(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const body = reqHandler.getRequest().body ?? {};
            const texts = readTexts(body.texts);
            const audience = readAudience(body.audience);
            const announcement = await this.announcements.send(viewer.userId, audience, texts);
            await recordAudit({
                action: "email.announcement_sent", entity: "email_announcement", entityId: announcement.id,
                changes: { audience: audience.kind, chosen: audience.ids.length, recipients: announcement.recipients, languages: announcement.languages },
                context: eventContextOf(reqHandler.getResponse()),
            });
            return httpExec.successAction(announcement, ConstHTTPRequest.INSERT_SUCCESS);
        });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, ANNOUNCEMENT_RULES);
    }
}
