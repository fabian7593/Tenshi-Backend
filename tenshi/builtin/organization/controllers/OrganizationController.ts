import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import OrganizationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationDTO";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { OrganizationClosingService } from "@TenshiJS/builtin/organization/services/OrganizationClosingService";
import { OrganizationRuleError } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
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
                private readonly closing: OrganizationClosingService = new OrganizationClosingService()) {
        super(Organization);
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
            const actor = await actorOf(jwt);
            if (!actor.isSuperAdmin && id !== (jwt.org ?? null)) throw new OrganizationRuleError("not_found", "The organization does not exist");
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

    /** GET /me/organizations: where the user is an active member ("current" marks the one of the token) */
    async myOrganizations(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const memberships = await this.organizations.mine(viewer.userId);
            // The name of each role as that company sees it (a role of its own included): the screens show it, never the code
            const roles = getPermissionService();
            const names = await Promise.all(memberships.map(async item => (await roles.roleOf(item.roleCode, item.id))?.name ?? null));
            return httpExec.successAction(memberships.map((item, index) => OrganizationService.toResponse(item, jwt.org ?? null, names[index])),
                ConstMessagesJson.MY_ORGANIZATIONS);
        });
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
