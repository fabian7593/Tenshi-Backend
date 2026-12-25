import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { Lead } from "@TenshiJS/entity/Lead";
import { recordAudit } from "@TenshiJS/audit/AuditRecorder";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { defineListSpec } from "@TenshiJS/generics/ListQuery";
import { listQueryOf, pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { LeadRuleError, LeadService } from "@TenshiJS/builtin/leads/services/LeadService";
import { readLead, readLeadChange } from "@TenshiJS/builtin/leads/validations/LeadValidations";

/*
    The controller of the module leads: the form of the landing page, which is public, and the list of its contacts for the people of
    the platform. What the list sorts, searches and filters by is LEAD_LIST; the rules are in LeadService.
*/

export const LEAD_LIST = defineListSpec({
    sort: ["created_date", "email", "name", "company", "kind", "status"],
    search: ["email", "name", "company"],
    filters: { kind: "eq", status: "eq", created_date: "date" },
    defaultSort: { column: "created_date", order: "desc" },
});

const LEAD_RULES: RuleTable = {
    errorClass: LeadRuleError,
    codes: { not_found: ConstStatusJson.NOT_FOUND },
    otherwise: ConstStatusJson.VALIDATIONS,
};

export default class LeadController extends ActionController {

    constructor(private readonly leads: LeadService = new LeadService()) {
        super(Lead);
    }

    /** POST /leads: the same answer for a new contact, for one that was already there and for a robot. */
    async receive(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const body = reqHandler.getRequest().body;
            const { input, errors } = readLead(body);
            if (errors.length > 0) return httpExec.validationError(ConstMessagesJson.INVALID_FIELDS, errors);
            // A field people do not see: only a robot fills it
            const robot = typeof body?.website === "string" && body.website.trim() !== "";
            if (!robot) await this.leads.receive(input, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ received: true }, ConstHTTPRequest.INSERT_SUCCESS);
        } catch (error) {
            return this.answerError(reqHandler, error);
        }
    }

    /** GET /leads/get_all */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.GET_ALL, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const { page, size } = pageOf(request);
            const { rows, total } = await this.leads.page(listQueryOf(request, LEAD_LIST), page, size);
            return httpExec.successAction(rows, ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** PUT /leads/edit?id= { status?, notes? } */
    async edit(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ httpExec }) => {
            const { change, errors } = readLeadChange(reqHandler.getRequest().body);
            if (errors.length > 0) return httpExec.validationError(ConstMessagesJson.INVALID_FIELDS, errors);
            const { lead, changed } = await this.leads.change(this.id(reqHandler), change);
            // Which fields changed, never the notes: they are about a person
            if (changed.length > 0) await this.audit(reqHandler, "lead.updated", lead.id, { changed, status: lead.status });
            return httpExec.successAction(lead, ConstHTTPRequest.UPDATE_SUCCESS);
        });
    }

    /** DELETE /leads/delete?id= */
    async remove(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ httpExec }) => {
            const id = this.id(reqHandler);
            await this.leads.remove(id);
            await this.audit(reqHandler, "lead.deleted", id, {});
            return httpExec.successAction({ id }, ConstHTTPRequest.DELETE_SUCCESS);
        });
    }

    private id(reqHandler: RequestHandler): number {
        const id = Number(reqHandler.getRequest().query?.id);
        if (!Number.isInteger(id) || id <= 0) throw new LeadRuleError("not_found", "There is no contact with this id");
        return id;
    }

    private async audit(reqHandler: RequestHandler, action: string, id: number, changes: Record<string, unknown>): Promise<void> {
        await recordAudit({ action, entity: "lead", entityId: String(id), context: eventContextOf(reqHandler.getResponse()), changes });
    }

    protected answerError(reqHandler: RequestHandler, error: unknown) {
        return this.answerRules(reqHandler, error, LEAD_RULES);
    }
}
