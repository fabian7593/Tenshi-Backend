import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController, { ActionContext } from "@TenshiJS/generics/Controller/ActionController";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import { agencyEnabled } from "@TenshiJS/tenancy/AgencyAccess";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { AgencyService } from "@TenshiJS/builtin/organization/services/AgencyService";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import {
    agencyRoleOfQuery, clientIdParam, parseAgencyAccess, parseAgencyRule, parseAssignment, parseClientCreate, parseClientTransfer,
} from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The routes of the agency shape (see AgencyRoutes.ts): the client workspaces of the active company, the rules of the access of its team,
    the assignments, the transfer, and what the client decides after it. The rules live in AgencyService; the switch TENANCY.SUB_ACCOUNTS
    is read there (404 sub_accounts_off).
*/
export default class AgencyController extends ActionController {

    constructor(private readonly agency: AgencyService = new AgencyService()) {
        super(Organization);
    }

    /** GET /organization/clients?page=&size= */
    async listClients(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.agency.listClients(activeOrganizationOf(jwt, "Organization"), page, size);
            return httpExec.successAction(rows, ConstMessagesJson.AGENCY_CLIENTS, paginationOf(total, page, size));
        });
    }

    /** POST /organization/clients { name } */
    async createClient(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const input = parseClientCreate(reqHandler.getRequest().body);
            const client = await this.agency.createClient(activeOrganizationOf(jwt, "Organization"), input.name, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(client, ConstMessagesJson.AGENCY_CLIENT_CREATED);
        });
    }

    /** GET /organization/clients/overview?page=&size= */
    async overview(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { totals, items, total } = await this.agency.overview(activeOrganizationOf(jwt, "Organization"), page, size, this.textLanguage(reqHandler));
            return httpExec.successAction({ totals, items }, ConstMessagesJson.AGENCY_OVERVIEW, paginationOf(total, page, size));
        });
    }

    /** GET /organization/agency_rules */
    async listRules(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.agency.listRules(activeOrganizationOf(jwt, "Organization")), ConstMessagesJson.AGENCY_RULES));
    }

    /** PUT /organization/agency_rules { agency_role, client_role, scope? } */
    async setRule(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const input = parseAgencyRule(reqHandler.getRequest().body);
            const rules = await this.agency.setRule(await actorOf(jwt), activeOrganizationOf(jwt, "Organization"), input, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(rules, ConstMessagesJson.AGENCY_RULE_SAVED);
        });
    }

    /** DELETE /organization/agency_rules?agency_role= */
    async removeRule(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const role = agencyRoleOfQuery(reqHandler.getRequest());
            const rules = await this.agency.removeRule(await actorOf(jwt), activeOrganizationOf(jwt, "Organization"), role, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(rules, ConstMessagesJson.AGENCY_RULE_REMOVED);
        });
    }

    /** GET /organization/clients/:id/assignments?page=&size= */
    async listAssignments(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.agency.listAssignments(activeOrganizationOf(jwt, "Organization"), clientIdParam(reqHandler.getRequest()), page, size);
            return httpExec.successAction(rows, ConstMessagesJson.AGENCY_ASSIGNMENTS, paginationOf(total, page, size));
        });
    }

    /** POST /organization/clients/:id/assignments { user_id } */
    async assign(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const request = reqHandler.getRequest();
            const { userId } = parseAssignment(request.body);
            const agencyId = activeOrganizationOf(jwt, "Organization");
            const clientId = clientIdParam(request);
            await this.agency.assign(await actorOf(jwt), agencyId, clientId, userId, eventContextOf(reqHandler.getResponse()));
            const { page, size } = pageOf(request);
            const { rows, total } = await this.agency.listAssignments(agencyId, clientId, page, size);
            return httpExec.successAction(rows, ConstMessagesJson.AGENCY_ASSIGNMENT_ADDED, paginationOf(total, page, size));
        });
    }

    /** DELETE /organization/clients/:id/assignments?user_id= */
    async unassign(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const request = reqHandler.getRequest();
            const { userId } = parseAssignment(request.body, request.query);
            const agencyId = activeOrganizationOf(jwt, "Organization");
            const clientId = clientIdParam(request);
            await this.agency.unassign(await actorOf(jwt), agencyId, clientId, userId, eventContextOf(reqHandler.getResponse()));
            const { page, size } = pageOf(request);
            const { rows, total } = await this.agency.listAssignments(agencyId, clientId, page, size);
            return httpExec.successAction(rows, ConstMessagesJson.AGENCY_ASSIGNMENT_REMOVED, paginationOf(total, page, size));
        });
    }

    /** GET /organization/clients/:id/possible_owners?page=&size= */
    async possibleOwners(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.agency.possibleOwners(activeOrganizationOf(jwt, "Organization"), clientIdParam(reqHandler.getRequest()), page, size);
            return httpExec.successAction(rows, ConstMessagesJson.AGENCY_POSSIBLE_OWNERS, paginationOf(total, page, size));
        });
    }

    /** POST /organization/clients/:id/transfer { email | user_id, confirm } */
    async transfer(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const input = parseClientTransfer(reqHandler.getRequest().body);
            const client = await this.agency.transfer(await actorOf(jwt), activeOrganizationOf(jwt, "Organization"), clientIdParam(reqHandler.getRequest()), input,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(client, ConstMessagesJson.AGENCY_CLIENT_TRANSFERRED);
        });
    }

    /** POST /organization/clients/:id/pause (2.1p) */
    async pause(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const client = await this.agency.pause(await actorOf(jwt), activeOrganizationOf(jwt, "Organization"), clientIdParam(reqHandler.getRequest()),
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(client, ConstMessagesJson.AGENCY_CLIENT_PAUSED);
        });
    }

    /** POST /organization/clients/:id/resume (2.1p) */
    async resume(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const client = await this.agency.resume(await actorOf(jwt), activeOrganizationOf(jwt, "Organization"), clientIdParam(reqHandler.getRequest()),
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(client, ConstMessagesJson.AGENCY_CLIENT_RESUMED);
        });
    }

    /** GET /me/client_workspaces?page=&size= */
    async myClients(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.agency.myClients(viewer.userId, page, size);
            return httpExec.successAction(rows, ConstMessagesJson.MY_CLIENT_WORKSPACES, paginationOf(total, page, size));
        });
    }

    /** GET /organization/agency_access */
    async accessOf(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) =>
            httpExec.successAction(await this.agency.accessOf(activeOrganizationOf(jwt, "Organization")), ConstMessagesJson.AGENCY_ACCESS));
    }

    /** PUT /organization/agency_access { role_code } */
    async keepAgency(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const input = parseAgencyAccess(reqHandler.getRequest().body);
            const view = await this.agency.keepAgency(await actorOf(jwt), activeOrganizationOf(jwt, "Organization"), input.roleCode, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(view, ConstMessagesJson.AGENCY_ACCESS_UPDATED);
        });
    }

    /** DELETE /organization/agency_access */
    async dismissAgency(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const result = await this.agency.dismissAgency(await actorOf(jwt), activeOrganizationOf(jwt, "Organization"), eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(result, ConstMessagesJson.AGENCY_ACCESS_REMOVED);
        });
    }

    /** With the switch off nothing of the agency shape exists: it answers 404 sub_accounts_off before the permission, the body or anything else is read. */
    protected async run(reqHandler: RequestHandler, action: string | null, work: (context: ActionContext) => Promise<unknown>): Promise<any> {
        if (!agencyEnabled()) {
            return this.answerError(reqHandler, new OrganizationRuleError("sub_accounts_off", "The agency shape is turned off (TENANCY.SUB_ACCOUNTS)"));
        }
        return super.run(reqHandler, action, work);
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}
