import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import { TenantRequiredError } from "@TenshiJS/tenancy/TenantContext";
import OrganizationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationDTO";
import { OrganizationService } from "@TenshiJS/builtin/organization/services/OrganizationService";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { organizationIdOf, parseOrganizationName, parseSwitchTarget } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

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

    constructor(private readonly organizations: OrganizationService = new OrganizationService()) {
        super(Organization);
    }

    /** POST /organization/add { name }: the user creates an organization and is its first owner */
    async create(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ viewer, httpExec }) => {
            const name = parseOrganizationName((reqHandler.getAdapter() as OrganizationDTO).entityFromPostBody().name);
            const organization = await this.organizations.create(viewer.userId, name, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(organization), ConstMessagesJson.ORGANIZATION_CREATED);
        });
    }

    /** PUT /organization/edit { name }: renames the active organization */
    async rename(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const name = parseOrganizationName((reqHandler.getAdapter() as OrganizationDTO).entityFromPutBody().name);
            const organization = await this.organizations.rename(activeOrganizationOf(jwt, "Organization"), name, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(organization), ConstMessagesJson.ORGANIZATION_UPDATED);
        });
    }

    /** DELETE /organization/delete?id=: closes the active organization (the super admin, any one) */
    async close(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const id = organizationIdOf(reqHandler.getRequest());
            const ended = await this.organizations.close(await actorOf(jwt), id, jwt.org ?? null, eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction({ id, status: "closed", sessions_ended: ended }, ConstMessagesJson.ORGANIZATION_CLOSED);
        });
    }

    /** GET /me/organizations: where the user is an active member ("current" marks the one of the token) */
    async myOrganizations(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, viewer, httpExec }) => {
            const memberships = await this.organizations.mine(viewer.userId);
            return httpExec.successAction(memberships.map(item => OrganizationService.toResponse(item, jwt.org ?? null)),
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
