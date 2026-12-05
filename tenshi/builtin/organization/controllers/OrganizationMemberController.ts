import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import OrganizationMemberDTO from "@TenshiJS/builtin/organization/dtos/OrganizationMemberDTO";
import { MemberService } from "@TenshiJS/builtin/organization/services/MemberService";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { memberIdParam, parseMemberChange, parseNewMember, parseOwnershipTransfer, rowIdOf } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The members of the active organization (see OrganizationMemberRoutes.ts). get and get_all are the
    generic ones: OrganizationMember is a tenant entity, so they only see this organization (an id of
    another one answers 404). Adding, changing and removing have the rules of MemberService.
*/
export default class OrganizationMemberController extends ActionController {

    constructor(private readonly members: MemberService = new MemberService()) {
        super(OrganizationMember);
    }

    /** POST /organization_member/add { user_id | email, role_code? } */
    async addMember(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ jwt, httpExec }) => {
            const input = parseNewMember((reqHandler.getAdapter() as OrganizationMemberDTO).entityFromPostBody());
            const member = await this.members.add(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"), input,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(member), ConstMessagesJson.ORGANIZATION_MEMBER_ADDED);
        });
    }

    /** PUT /organization_member/edit?id= { role_code?, status? } */
    async changeMember(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ jwt, httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            const input = parseMemberChange((reqHandler.getAdapter() as OrganizationMemberDTO).entityFromPutBody());
            const member = await this.members.change(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"), id, input,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(member), ConstMessagesJson.ORGANIZATION_MEMBER_UPDATED);
        });
    }

    /** POST /organization_member/:id/transfer_ownership { previous_owner_role? }: the owner hands the organization to another member */
    async transferOwnership(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const memberId = memberIdParam(reqHandler.getRequest());
            const input = parseOwnershipTransfer(reqHandler.getRequest().body);
            const member = await this.members.transferOwnership(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"),
                memberId, eventContextOf(reqHandler.getResponse()), input.previousOwnerRole);
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(member), ConstMessagesJson.ORGANIZATION_OWNERSHIP_TRANSFERRED);
        });
    }

    /** DELETE /organization_member/delete?id= */
    async removeMember(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ jwt, httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            const member = await this.members.remove(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"), id,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(reqHandler.getAdapter().entityToResponse(member), ConstMessagesJson.ORGANIZATION_MEMBER_REMOVED);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}
