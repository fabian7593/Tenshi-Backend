import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { roleNameIn } from "@TenshiJS/rbac/RoleTexts";
import { Language } from "@TenshiJS/i18n/Languages";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import { MyMembership } from "@TenshiJS/tenancy/Memberships";
import OrganizationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationDTO";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { OrganizationClosingService } from "@TenshiJS/builtin/organization/services/OrganizationClosingService";
import { OrganizationDomainService } from "@TenshiJS/builtin/organization/services/OrganizationDomain";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { OrganizationKindCode, kindsOf } from "@TenshiJS/builtin/organization/utils/OrganizationKinds";
import { organizationNumbers } from "@TenshiJS/builtin/organization/utils/OrganizationCounts";
import { CONSOLE_KINDS, consoleExtrasOf, listConsoleOrganizations } from "@TenshiJS/builtin/organization/services/OrganizationConsoleList";
import { ORGANIZATION_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { announceListWarnings, parseListQuery } from "@TenshiJS/generics/ListQuery";
import { pageOf, paginationOf } from "@TenshiJS/helpers/RequestParams";
import { organizationIdOf, parseLeaveTarget, parseOrganizationName, parseSwitchTarget } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/** The active organization of the token, or TenantRequiredError (403: choose one first). */
export function activeOrganizationOf(jwt: JWTObject, entity: string): string {
    if (typeof jwt.org !== "string" || jwt.org === "") {
        throw new TenantRequiredError(entity);
    }
    return jwt.org;
}

/*
    The routes of the organizations (see OrganizationRoutes.ts). The list of every organization is
    the generic get_all (the platform); the rest are actions with their own rules
    (OrganizationService).
*/
export default class OrganizationController extends ActionController {

    constructor(private readonly organizations: OrganizationService = new OrganizationService(),
                private readonly closing: OrganizationClosingService = new OrganizationClosingService(),
                private readonly domains: OrganizationDomainService = new OrganizationDomainService()) {
        super(Organization);
    }

    /**
     * GET /organization/get_all: every company of the platform, with its numbers and (2.1p) its oldest active owner, owners_count, kind,
     * agency and pause; ?kind= filters (an unknown kind is ignored, with a Warning header) and ?q= also searches the email of its owners
     */
    async listAll(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ httpExec }) => {
            const request = reqHandler.getRequest();
            const { page, size } = pageOf(request);
            const list = parseListQuery(request.query as Record<string, unknown>, ORGANIZATION_LIST);
            const asked = typeof request.query?.kind === "string" && request.query.kind.trim() !== "" ? request.query.kind.trim() : null;
            const kind = asked !== null && (CONSOLE_KINDS as ReadonlyArray<string>).includes(asked) ? asked as OrganizationKindCode : null;
            if (asked !== null && kind === null) list.warnings.push("invalid kind ignored");
            announceListWarnings(reqHandler.getResponse(), list);
            const { rows, total } = await listConsoleOrganizations(list, kind, page, size);
            const ids = rows.map(row => String(row.id));
            const numbers = await organizationNumbers(ids);
            const extras = await consoleExtrasOf(ids, null);
            const adapter = new OrganizationDTO(request);
            const answer = rows.map(row => ({ ...adapter.entityToResponse(row), ...(numbers.get(String(row.id)) ?? {}), ...(extras.get(String(row.id)) ?? {}) }));
            return httpExec.successAction(answer, ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** POST /organization/add { name }: the user creates an organization and is its first owner */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const name = parseOrganizationName((reqHandler.getAdapter() as OrganizationDTO).entityFromPostBody().name);
            const platformRole = String(jwt.platform_role ?? jwt.role ?? "");
            const organization = await this.organizations.create(viewer.userId, name, eventContextOf(reqHandler.getResponse()), platformRole);
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(organization), ConstMessagesJson.ORGANIZATION_CREATED);
        });
    }

    /** POST /me/organization/leave { organization_id? }: the person leaves a company on their own (default: the active one) */
    async leave(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const target = parseLeaveTarget(reqHandler.getRequest().body) ?? activeOrganizationOf(jwt, "Organization");
            const answer = await this.organizations.leave(viewer.userId, target, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(answer, ConstMessagesJson.ORGANIZATION_MEMBER_REMOVED);
        });
    }

    /**
     * PUT /organization/edit?id= { name }: renames the active organization; with ?id= of another company, only the platform super admin
     * does (anyone else gets 404, like close_preview), and the audit says via platform
     */
    async rename(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const name = parseOrganizationName((reqHandler.getAdapter() as OrganizationDTO).entityFromPutBody().name);
            const asked = reqHandler.getRequest().query?.id === undefined ? null : organizationIdOf(reqHandler.getRequest());
            const active = typeof jwt.org === "string" && jwt.org !== "" ? jwt.org : null;
            let target: string;
            let via: "platform" | null = null;
            if (asked !== null && asked !== active) {
                if (!(await actorOf(jwt)).isSuperAdmin) throw new OrganizationRuleError("not_found", "The organization does not exist");
                target = asked;
                via = "platform";
            } else {
                target = activeOrganizationOf(jwt, "Organization");
            }
            const organization = await this.organizations.rename(target, name, eventContextOf(reqHandler.getResponse()), via);
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(organization), ConstMessagesJson.ORGANIZATION_UPDATED);
        });
    }

    /**
     * DELETE /organization/delete?id=: closes the active organization (the super admin, any one): on the last paid day when a
     * period is paid ahead (status closing_scheduled), at once otherwise (status closed)
     */
    async close(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const id = organizationIdOf(reqHandler.getRequest());
            const result = await this.closing.close(await actorOf(jwt), id, jwt.org ?? null, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(result, result.status === "closed" ? ConstMessagesJson.ORGANIZATION_CLOSED : ConstMessagesJson.ORGANIZATION_CLOSING_SCHEDULED);
        });
    }

    /** GET /organization/close_preview?id=: what closing would do, changing nothing */
    async closePreview(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const id = organizationIdOf(reqHandler.getRequest());
            await this.closing.assertMayClose(await actorOf(jwt), id, jwt.org ?? null);
            return httpExec.successAction(await this.closing.preview(id), ConstMessagesJson.ORGANIZATION_CLOSE_PREVIEW);
        });
    }

    /** POST /organization/close_undo?id=: undoes a scheduled closing (the subscription it stopped goes on) */
    async closeUndo(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const id = organizationIdOf(reqHandler.getRequest());
            const actor = await actorOf(jwt);
            if (!actor.isSuperAdmin && id !== (jwt.org ?? null)) throw new OrganizationRuleError("not_found", "The organization does not exist");
            return httpExec.successAction(await this.closing.undo(id, eventContextOf(reqHandler.getResponse())), ConstMessagesJson.ORGANIZATION_CLOSING_CANCELED);
        });
    }

    /**
     * GET /me/organizations: where the user is an active member ("current" marks the one of the token). ?on_hold=true adds the companies
     * that suspended the user, so a screen can say why they cannot enter.
     */
    async myOrganizations(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const memberships = await this.organizations.mine(viewer.userId, reqHandler.getRequest().query?.on_hold === "true");
            return httpExec.successAction(await this.companyRows(jwt, viewer.userId, memberships, this.textLanguage(reqHandler)), ConstMessagesJson.MY_ORGANIZATIONS);
        });
    }

    /**
     * GET /me/organizations/by-domain?host=: the rows of GET /me/organizations that open at that host (2.1r.2). [] when the person has none
     * there; the same 404 as GET /public/branding/by-domain when the host opens no company.
     */
    async myOrganizationsByDomain(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            reqHandler.getResponse().setHeader("Cache-Control", "private, no-store");
            const host = reqHandler.getRequest().query?.host;
            const here = typeof host === "string" ? await this.domains.membershipsAt(host, await this.organizations.mine(viewer.userId)) : null;
            if (here === null) throw new OrganizationRuleError("not_found", "The organization does not exist");
            return httpExec.successAction(await this.companyRows(jwt, viewer.userId, here, this.textLanguage(reqHandler)), ConstMessagesJson.MY_ORGANIZATIONS);
        });
    }

    /** The [memberships] of [userId] as the answers show them to a person who reads [language]. */
    private async companyRows(jwt: JWTObject, userId: string, memberships: MyMembership[], language: Language): Promise<any[]> {
        // The name of each role as that company sees it (a role of its own included): the screens show it, never the code
        const roles = getPermissionService();
        const names = await Promise.all(memberships.map(async item => roleNameIn(await roles.roleOf(item.roleCode, item.id), language)));
        // 2.1p: the kind of each company for this person (agency, client or standard), from the one place every route uses
        const kinds = await kindsOf(userId, memberships.map(item => item.id));
        return memberships.map((item, index) => OrganizationService.toResponse(item, jwt.org ?? null, names[index], kinds.get(item.id)));
    }

    /** POST /me/organization { organization_id }: new tokens for that organization (null = none) */
    async switchOrganization(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const target = parseSwitchTarget(reqHandler.getRequest().body);
            const answer = await this.organizations.switchTo(jwt, target, reqHandler, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(answer, ConstMessagesJson.ORGANIZATION_SWITCHED);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}
