import { Request } from "express";
import { config } from "@TenshiJS/index";
import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { paginationOf } from "@TenshiJS/helpers/RequestParams";
import { CustomerChatSettings } from "@TenshiJS/entity/CustomerChatSettings";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { isSupportedLanguage } from "@TenshiJS/i18n/Languages";
import { requestLanguage } from "@TenshiJS/i18n/ActiveLanguages";
import { sameSecret } from "@TenshiJS/utils/apiKeyUtils";
import { customerChatService, readSettingsInput } from "@TenshiJS/builtin/customer_chat/services/CustomerChatService";
import { customerChatVisitorService, VisitorRequest } from "@TenshiJS/builtin/customer_chat/services/CustomerChatVisitorService";
import { CUSTOMER_CHAT_RULES } from "@TenshiJS/builtin/customer_chat/utils/CustomerChatErrors";

/** The header the web sends with the website a visitor is on (trusted only with the API key of the web). */
export const EMBED_ORIGIN_HEADER = "x-embed-origin";
/** The header with the token of the browser of a visitor (never in the URL, so it is never in a log). */
export const VISITOR_SESSION_HEADER = "x-visitor-session";

function header(req: Request, name: string): string {
    const value = req.headers[name];
    return String(Array.isArray(value) ? value[0] : value ?? "").trim();
}

/** The website the web says a visitor is on, or null when the web does not say it (the header alone is worth nothing). */
export function originFromWeb(req: Request): string | null {
    const origin = header(req, EMBED_ORIGIN_HEADER);
    return origin !== "" && sameSecret(header(req, "x-api-key"), config.SERVER.SECRET_API_KEY) ? origin.slice(0, 200) : null;
}

/**
 * Where a request of a visitor comes from: the website the web says (x-embed-origin, only when the request carries the API key of the
 * web: it calls on behalf of the browser) or the Origin of the browser itself. None: the request is refused.
 */
export function originOfRequest(req: Request): string | null {
    const fromWeb = originFromWeb(req);
    if (fromWeb !== null) return fromWeb;
    const origin = header(req, "origin");
    return origin === "" || origin === "null" ? null : origin.slice(0, 200);
}

/** Spec 130 (5.10): the routes of the company (JWT) and the public door of its visitors (no JWT, no API key). */
export default class CustomerChatController extends ActionController {

    constructor() {
        super(CustomerChatSettings);
    }

    private answer(reqHandler: RequestHandler, work: (viewer: RequestViewer) => Promise<unknown>, message: string = ConstHTTPRequest.GET_BY_ID_SUCCESS): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => httpExec.successAction(await work(viewer), message));
    }

    /** GET /customer-chat */
    getSettings(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => customerChatService().view(viewer));
    }

    /** PUT /customer-chat */
    putSettings(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const { view, changed } = await customerChatService().update(viewer, () => readSettingsInput(reqHandler.getRequest().body));
            if (changed.length > 0) await this.audit(reqHandler, "customer_chat.updated", { changed, enabled: view.settings.enabled });
            return view;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** POST /customer-chat/key */
    rotateKey(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const view = await customerChatService().rotateKey(viewer);
            await this.audit(reqHandler, "customer_chat.key_rotated", {});
            return view;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** GET /customer-chat/conversations */
    getConversations(reqHandler: RequestHandler): Promise<any> {
        const query = reqHandler.getRequest().query ?? {};
        // The list in data and the page in pagination, like every list of the API
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const page = await customerChatService().conversations(viewer, Number(query.page ?? 1), Number(query.size ?? 20));
            return httpExec.successAction(page.conversations, ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(page.total, page.page, page.size));
        });
    }

    /** GET /customer-chat/conversations/:id */
    getConversation(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => customerChatService().conversation(viewer, String(reqHandler.getRequest().params.id ?? "")));
    }

    /** DELETE /customer-chat/conversations/:id */
    deleteConversation(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const id = String(reqHandler.getRequest().params.id ?? "");
            await customerChatService().remove(viewer, id);
            await this.audit(reqHandler, "customer_chat.conversation_deleted", {}, id);
            return { id, deleted: true };
        }, ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** The public door answers like the others, without a JWT. */
    private async open(reqHandler: RequestHandler, work: () => Promise<unknown>, message: string = ConstHTTPRequest.GET_BY_ID_SUCCESS): Promise<any> {
        try {
            return this.httpExec(reqHandler).successAction(await work(), message);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    private visitor(reqHandler: RequestHandler, token: unknown): VisitorRequest {
        const req = reqHandler.getRequest();
        return { key: req.params.key, origin: originOfRequest(req), token };
    }

    /** GET /customer-chat/public/:key */
    publicConfig(reqHandler: RequestHandler): Promise<any> {
        return this.open(reqHandler, () => customerChatVisitorService().publicConfig(reqHandler.getRequest().params.key));
    }

    /** POST /customer-chat/public/:key/opened: the web says where the line was opened (always the same answer) */
    publicOpened(reqHandler: RequestHandler): Promise<any> {
        const req = reqHandler.getRequest();
        return this.open(reqHandler, async () => {
            await customerChatVisitorService().noteOpened(req.params.key, originFromWeb(req));
            return { received: true };
        }, ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** GET /customer-chat/public/:key/messages (x-visitor-session) */
    publicHistory(reqHandler: RequestHandler): Promise<any> {
        const token = header(reqHandler.getRequest(), VISITOR_SESSION_HEADER) || null;
        return this.open(reqHandler, () => customerChatVisitorService().history(this.visitor(reqHandler, token)));
    }

    /** POST /customer-chat/public/:key/messages { session, message, language } */
    publicAsk(reqHandler: RequestHandler): Promise<any> {
        const body = reqHandler.getRequest().body ?? {};
        const language = isSupportedLanguage(body.language) ? body.language : requestLanguage(reqHandler.getRequest().headers?.["accept-language"]);
        return this.open(reqHandler, () => customerChatVisitorService().ask(this.visitor(reqHandler, body.session ?? null), body.message, language),
            ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** POST /customer-chat/public/:key/email { session, email } */
    publicEmail(reqHandler: RequestHandler): Promise<any> {
        const body = reqHandler.getRequest().body ?? {};
        return this.open(reqHandler, () => customerChatVisitorService().leaveEmail(this.visitor(reqHandler, body.session ?? null), body.email,
            eventContextOf(reqHandler.getResponse())), ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** What changed and who (never the greeting, the websites or the key: the names of the fields only). */
    private async audit(reqHandler: RequestHandler, action: string, changes: Record<string, unknown>, entityId: string | null = null): Promise<void> {
        await recordAudit({ action, entity: "customer_chat", entityId, context: eventContextOf(reqHandler.getResponse()), changes });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, CUSTOMER_CHAT_RULES);
    }
}
