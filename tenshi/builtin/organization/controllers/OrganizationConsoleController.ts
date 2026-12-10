import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { ownerRoleCode } from "@TenshiJS/rbac/RoleGuard";
import { supportOfToken } from "@TenshiJS/tenancy/PlatformGuard";
import OrganizationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationDTO";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { OrganizationSuspensionService } from "@TenshiJS/builtin/organization/services/OrganizationSuspensionService";
import { SupportAccessService, supportAccessMode } from "@TenshiJS/builtin/organization/services/SupportAccessService";
import { OrganizationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { organizationNumbers } from "@TenshiJS/builtin/organization/utils/OrganizationCounts";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { OrganizationRuleError, UUID, organizationIdOf, parseReason } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { consoleExtrasOf, listConsoleMembers } from "@TenshiJS/builtin/organization/services/OrganizationConsoleList";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";

/*
    The platform console of the companies (see OrganizationConsoleRoutes.ts): one company by id, suspend and reactivate it, and
    the support visits ("enter as support"). The rules live in OrganizationSuspensionService and SupportAccessService.
*/

const notFound = () => new OrganizationRuleError("not_found", "The organization does not exist");

export default class OrganizationConsoleController extends ActionController {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly suspension: OrganizationSuspensionService = new OrganizationSuspensionService(),
                private readonly support: SupportAccessService = new SupportAccessService(),
                private readonly accounts: OrganizationService = new OrganizationService()) {
        super(Organization);
    }

    /**
     * GET /organization/get?id=: one company with the row of get_all. The platform (organization.get_all) reads any; everyone else
     * only the active company of the token, any other id (or one that does not exist) answers 404.
     */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const id = organizationIdOf(reqHandler.getRequest());
            const platformRole = String(jwt.platform_role ?? jwt.role ?? "");
            const platform = (await getPermissionService().check(platformRole, ORGANIZATION_PERMISSIONS.LIST)).allowed;
            if (!platform && id !== (jwt.org ?? null)) throw notFound();
            const organization = await this.organizations.findOrganization(id);
            if (organization === null) throw notFound();
            const numbers = (await organizationNumbers([id])).get(id) ?? {};
            // 2.1p: the owner, the kind and the pause; the platform sees what the company really is, anybody else what they see in GET /me/organizations
            const extras = (await consoleExtrasOf([id], platform ? null : String(jwt.id))).get(id) ?? {};
            const row: any = { ...new OrganizationDTO(reqHandler.getRequest()).entityToResponse(organization), ...numbers, ...extras };
            // Why it is suspended is for the platform and for the owner of the company only
            if (!platform && String(jwt.role ?? "") !== ownerRoleCode()) row.suspended_reason = null;
            return httpExec.successAction(row, ConstMessagesJson.ORGANIZATION_DETAIL);
        });
    }

    /** GET /organization/console/:id/members?q=&status=&page=&size= (2.1p): the members of any company, for the platform */
    async members(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const id = String(request.params?.id ?? "");
            if (!UUID.test(id)) throw notFound();
            const { page, size } = pageOf(request);
            const text = (value: unknown): string | null => typeof value === "string" && value.trim() !== "" && value.trim().length <= 200 ? value.trim() : null;
            const { rows, total } = await listConsoleMembers(id, text(request.query?.q), text(request.query?.status), page, size, this.textLanguage(reqHandler));
            return httpExec.successAction(rows, ConstMessagesJson.ORGANIZATION_CONSOLE_MEMBERS, paginationOf(total, page, size));
        });
    }

    /** POST /organization/suspend?id= { reason } */
    async suspend(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const id = organizationIdOf(reqHandler.getRequest());
            const reason = parseReason(reqHandler.getRequest().body?.reason);
            const result = await this.suspension.suspend(viewer.userId, id, reason, eventContextOf(reqHandler.getResponse(), viewer.userId));
            return httpExec.successAction(result, ConstMessagesJson.ORGANIZATION_SUSPENDED);
        });
    }

    /** POST /organization/reactivate?id= */
    async reactivate(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const id = organizationIdOf(reqHandler.getRequest());
            const result = await this.suspension.reactivate(id, eventContextOf(reqHandler.getResponse(), viewer.userId));
            return httpExec.successAction(result, ConstMessagesJson.ORGANIZATION_REACTIVATED);
        });
    }

    /** POST /organization/support_session?id= { reason }: new tokens inside the company, as a support visit (404 while SUPPORT_ACCESS is off) */
    async startSupport(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (supportAccessMode() === "off") throw notFound();
            const id = organizationIdOf(reqHandler.getRequest());
            const reason = parseReason(reqHandler.getRequest().body?.reason);
            const answer = await this.support.start(jwt, id, reason, reqHandler, eventContextOf(reqHandler.getResponse(), viewer.userId));
            return httpExec.successAction(answer, ConstMessagesJson.SUPPORT_SESSION_STARTED);
        });
    }

    /** POST /organization/support_session/end: the visit ends; new tokens without a company (404 while SUPPORT_ACCESS is off) */
    async endSupport(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            if (supportAccessMode() === "off") throw notFound();
            if (supportOfToken(jwt) === null) throw new OrganizationRuleError("not_in_support", "This session is not a support visit");
            const answer = await this.accounts.switchTo(jwt, null, reqHandler, eventContextOf(reqHandler.getResponse(), viewer.userId));
            return httpExec.successAction(answer, ConstMessagesJson.SUPPORT_SESSION_ENDED);
        });
    }

    /** GET /organization/support_visits?page=&size=: who entered the active company as support, newest first */
    async visits(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const { page, size } = pageOf(reqHandler.getRequest());
            const { rows, total } = await this.support.visitsOf(activeOrganizationOf(jwt, "Organization"), page, size);
            return httpExec.successAction(rows, ConstMessagesJson.SUPPORT_VISITS, paginationOf(total, page, size));
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}
