import { hideAgencyAuthors } from "@TenshiJS/builtin/organization/services/AgencyPrivacy";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { RequestHandler } from "@TenshiJS/modules/index";
import ActionController from "@TenshiJS/generics/Controller/ActionController";
import { ConstFunctions, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { OrganizationMember } from "@TenshiJS/entity/OrganizationMember";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { actorOf } from "@TenshiJS/rbac/RoleGuard";
import OrganizationMemberDTO from "@TenshiJS/builtin/organization/dtos/OrganizationMemberDTO";
import { MemberService } from "@TenshiJS/builtin/organization/services/MemberService";
import { OrganizationMemberRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { ConstHTTPRequest, ConstStatusJson } from "@TenshiJS/consts/Const";
import { runRequestTransaction } from "@TenshiJS/generics/RequestHandler/RequestTransaction";
import { listQueryOf } from "@TenshiJS/helpers/RequestParams";
import { MEMBER_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { activeOrganizationOf } from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_RULES } from "@TenshiJS/builtin/organization/utils/OrganizationErrorRules";
import { memberIdParam, parseMemberChange, parseNewMember, parseOwnershipTransfer, rowIdOf } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The members of the active organization (see OrganizationMemberRoutes.ts). get and get_all are the
    generic ones: OrganizationMember is a tenant entity, so they only see this organization (an id of
    another one answers 404). Adding, changing and removing have the rules of MemberService.
*/
export default class OrganizationMemberController extends ActionController {

    constructor(private readonly members: MemberService = new MemberService(),
                private readonly people: OrganizationMemberRepository = new OrganizationMemberRepository()) {
        super(OrganizationMember, people);
    }

    /**
     * GET /organization_member/get_all: the members with their name and email (a join), searched (q), sorted and paged in the
     * database. Without ?status= the removed members are left out (?status=removed lists them).
     */
    async getAll(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().getAllService(reqHandler, async (_jwtData, httpExec, page, size) => {
            try {
                const list = listQueryOf(reqHandler.getRequest(), reqHandler.getListSpec() ?? MEMBER_LIST);
                const { rows, total } = await this.people.listWithPeople(list, page, size);
                const adapter = reqHandler.getAdapter() as OrganizationMemberDTO;
                return httpExec.successAction(await hideAgencyAuthors(currentOrganizationId(), rows.map(row => adapter.entityToResponse(row.member, row.person))),
                    ConstHTTPRequest.GET_ALL_SUCCESS, { total, page, size, total_pages: size > 0 ? Math.ceil(total / size) : 1 });
            } catch (error: any) {
                return await httpExec.databaseError(error, null, reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    /** GET /organization_member/get?id=: one member of this organization (any state) with its name and email */
    async getById(reqHandler: RequestHandler): Promise<any> {
        return runRequestTransaction(reqHandler, () => this.getService().getByIdService(reqHandler, async (_jwtData, httpExec, id) => {
            try {
                const found = Number.isInteger(Number(id)) ? await this.people.findWithPerson(Number(id)) : null;
                if (found === null) return httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
                return httpExec.successAction((await hideAgencyAuthors(currentOrganizationId(), [(reqHandler.getAdapter() as OrganizationMemberDTO).entityToResponse(found.member, found.person)]))[0],
                    ConstHTTPRequest.GET_BY_ID_SUCCESS);
            } catch (error: any) {
                return await httpExec.databaseError(error, null, reqHandler.getMethod(), this.getControllerName());
            }
        }));
    }

    /** The answer of a member: the row and its person. */
    private async responseOf(reqHandler: RequestHandler, member: OrganizationMember): Promise<any> {
        const found = await this.people.findWithPerson(member.id);
        return (await hideAgencyAuthors(currentOrganizationId(), [(reqHandler.getAdapter() as OrganizationMemberDTO).entityToResponse(member, found?.person ?? null)]))[0];
    }

    /**
     * POST /organization_member/add { user_id | email, role_code? }. Off by default (TENANCY.MEMBERS_DIRECT_ADD): it then answers 404
     * like a route that does not exist, for everyone, before the permission, the body or any account is looked up (so it cannot tell
     * whether an email has an account). The switch is read on every call.
     */
    async addMember(reqHandler: RequestHandler): Promise<any> {
        if (!ConfigManager.getInstance().getConfig().TENANCY.MEMBERS_DIRECT_ADD) {
            return this.httpExec(reqHandler).dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.ROUTE_DONT_EXISTS);
        }
        return this.run(reqHandler, ConstFunctions.CREATE, async ({ jwt, httpExec }) => {
            const input = parseNewMember((reqHandler.getAdapter() as OrganizationMemberDTO).entityFromPostBody());
            const member = await this.members.add(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"), input,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(await this.responseOf(reqHandler, member), ConstMessagesJson.ORGANIZATION_MEMBER_ADDED);
        });
    }

    /** PUT /organization_member/edit?id= { role_code?, status? } */
    async changeMember(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.UPDATE, async ({ jwt, httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            const input = parseMemberChange((reqHandler.getAdapter() as OrganizationMemberDTO).entityFromPutBody());
            const member = await this.members.change(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"), id, input,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(await this.responseOf(reqHandler, member), ConstMessagesJson.ORGANIZATION_MEMBER_UPDATED);
        });
    }

    /** POST /organization_member/:id/transfer_ownership { previous_owner_role? }: the owner hands the organization to another member */
    async transferOwnership(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, null, async ({ jwt, httpExec }) => {
            const memberId = memberIdParam(reqHandler.getRequest());
            const input = parseOwnershipTransfer(reqHandler.getRequest().body);
            const member = await this.members.transferOwnership(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"),
                memberId, eventContextOf(reqHandler.getResponse()), input.previousOwnerRole);
            return httpExec.successAction(await this.responseOf(reqHandler, member), ConstMessagesJson.ORGANIZATION_OWNERSHIP_TRANSFERRED);
        });
    }

    /** DELETE /organization_member/delete?id= */
    async removeMember(reqHandler: RequestHandler): Promise<any> {
        return this.run(reqHandler, ConstFunctions.DELETE, async ({ jwt, httpExec }) => {
            const id = rowIdOf(reqHandler.getRequest());
            const member = await this.members.remove(await actorOf(jwt), activeOrganizationOf(jwt, "OrganizationMember"), id,
                eventContextOf(reqHandler.getResponse()));
            return httpExec.successAction(await this.responseOf(reqHandler, member), ConstMessagesJson.ORGANIZATION_MEMBER_REMOVED);
        });
    }

    protected async answerError(reqHandler: RequestHandler, error: unknown): Promise<any> {
        return this.answerRules(reqHandler, error, ORGANIZATION_RULES);
    }
}
