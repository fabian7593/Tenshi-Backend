import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { RequestViewer } from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { RequestError } from "@TenshiJS/errors/RequestError";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import type HttpAction from "@TenshiJS/helpers/HttpAction";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { AiMemory } from "@TenshiJS/ai/entities/AiMemory";
import { aiMemoryService } from "@TenshiJS/builtin/ai/services/AIMemoryService";

/** Its errors are RequestError (AIRequestError): each one answers its own status, with its reason. */
const MEMORY_RULES: RuleTable[] = [
    { errorClass: RequestError, codes: {}, otherwise: (error: RequestError, httpExec: HttpAction) => httpExec.dynamicErrorMessageDirectly(error.status, error.message, dataOf(error, error.data)) },
];

/** Phase 4 (spec 130, d16 to d19): what the AI remembers about me, and its switches. */
export default class AIMemoryController extends ActionController {

    constructor() {
        super(AiMemory);
    }

    private answer(reqHandler: RequestHandler, work: (viewer: RequestViewer, id: string) => Promise<unknown>, message: string = ConstHTTPRequest.GET_BY_ID_SUCCESS): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) =>
            httpExec.successAction(await work(viewer, String(reqHandler.getRequest().params.id ?? "")), message));
    }

    private body(reqHandler: RequestHandler): Record<string, unknown> {
        const body = reqHandler.getRequest().body;
        return body && typeof body === "object" ? body : {};
    }

    /** GET /ai/memory?conversation_id= */
    getMemory(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => {
            const conversation = reqHandler.getRequest().query?.conversation_id;
            return aiMemoryService().view(viewer, typeof conversation === "string" && conversation.trim() !== "" ? conversation.trim().slice(0, 36) : null);
        });
    }

    /** POST /ai/memory { text, conversation_id?, message_id? } */
    addMemory(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => aiMemoryService().add(viewer, this.body(reqHandler)), ConstHTTPRequest.INSERT_SUCCESS);
    }

    /** PUT /ai/memory/:id { text } */
    putMemory(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => aiMemoryService().edit(viewer, id, this.body(reqHandler)), ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** DELETE /ai/memory/:id */
    deleteMemory(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => aiMemoryService().remove(viewer, id), ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** DELETE /ai/memory */
    deleteAll(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => aiMemoryService().removeAll(viewer), ConstHTTPRequest.DELETE_SUCCESS);
    }

    /** PUT /ai/memory/switch { enabled } */
    putSwitch(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => aiMemoryService().setPerson(viewer, this.body(reqHandler)), ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** PUT /ai/memory/chats/:id { private } */
    putChat(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => aiMemoryService().setChat(viewer, id, this.body(reqHandler)), ConstHTTPRequest.UPDATE_SUCCESS);
    }

    /** GET /ai/memory/answers/:id */
    getAnswer(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, (viewer, id) => aiMemoryService().ofAnswer(viewer, id));
    }

    /** GET /ai/memory/company */
    getCompany(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, viewer => aiMemoryService().company(viewer));
    }

    /** PUT /ai/memory/company { enabled }: audited, it changes what every person of the company gets. */
    putCompany(reqHandler: RequestHandler): Promise<any> {
        return this.answer(reqHandler, async viewer => {
            const company = await aiMemoryService().setCompany(viewer, this.body(reqHandler));
            await recordAudit({
                action: "ai_memory.company_updated", entity: "organization", entityId: currentOrganizationId(), context: eventContextOf(reqHandler.getResponse()),
                changes: { enabled: company.enabled },
            });
            return company;
        }, ConstHTTPRequest.UPDATE_SUCCESS);
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, MEMORY_RULES);
    }
}
