import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationMemberDTO from "@TenshiJS/builtin/organization/dtos/OrganizationMemberDTO";
import OrganizationMemberController from "@TenshiJS/builtin/organization/controllers/OrganizationMemberController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { MEMBER_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { ORGANIZATION_MEMBER } from "@TenshiJS/builtin/organization/OrganizationSchemas";

/**
 * The members of the active organization (multi-tenant,; made with the generator of
 * automation/, then adapted). OrganizationMember is a tenant entity, so every route only reaches the
 * organization of the token (an id of another organization answers 404).
 *
 *   GET    /organization_member/get?id=                                                (organization.member_read)
 *   GET    /organization_member/get_all                                                (organization.member_read)
 *   POST   /organization_member/add          { user_id | email, role_code? }           (organization.member_manage; only while
 *                                            TENANCY.MEMBERS_DIRECT_ADD is on, else 404: people join by invitation)
 *   PUT    /organization_member/edit?id=     { role_code?, status? }: ends its sessions (organization.member_manage)
 *   POST   /organization_member/:id/transfer_ownership   the owner hands the organization over (organization.transfer)
 *   DELETE /organization_member/delete?id=   removes it (the row stays as "removed")   (organization.member_manage)
 */
class OrganizationMemberRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationMemberController(), "/organization_member");
    }

    private handler(req: Request, res: Response, method: string, permission: string): RequestHandler {
        return new RequestHandlerBuilder(res, req)
            .setAdapter(new OrganizationMemberDTO(req))
            .setMethod(method)
            .setListQuery(MEMBER_LIST)
            .requirePermission(permission)
            .isLogicalDelete()
            .build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationMemberController;
        const { MEMBER_READ, MEMBER_MANAGE } = ORGANIZATION_PERMISSIONS;

        this.router.get(`${base}/get`, (req: Request, res: Response) =>
            controller().getById(this.handler(req, res, "getOrganizationMember", MEMBER_READ)));
        this.router.get(`${base}/get_all`, (req: Request, res: Response) =>
            controller().getAll(this.handler(req, res, "getOrganizationMembers", MEMBER_READ)));
        this.router.post(`${base}/add`, (req: Request, res: Response) =>
            controller().addMember(this.handler(req, res, "addOrganizationMember", MEMBER_MANAGE)));
        this.router.put(`${base}/edit`, (req: Request, res: Response) =>
            controller().changeMember(this.handler(req, res, "updateOrganizationMember", MEMBER_MANAGE)));
        this.router.post(`${base}/:id/transfer_ownership`, (req: Request, res: Response) =>
            controller().transferOwnership(this.handler(req, res, "transferOrganizationOwnership", ORGANIZATION_PERMISSIONS.TRANSFER)));
        this.describe("post", `${base}/:id/transfer_ownership`, {
            summary: "Hand the ownership of the active organization to another active member (the owner keeps a role below)",
            description: "Only the owner (permission organization.transfer). previous_owner_role is the role the owner keeps: one the organization " +
                "can give, below the owner (else 403 not_assignable or forbidden_level; an unknown code answers 400 unknown_role). Without it the " +
                "owner becomes an admin when the organization can give that role, else a member. The new owner counts one more company of theirs: " +
                "409 organization_limit when they own TENANCY.MAX_OWNED_ORGANIZATIONS already (the platform super admin has no limit). " +
                "The sessions of both in the organization end: they enter again with the new role. The cards the owner saved there are removed and never charged " +
                "again: the plan goes on until the day it is paid, the renewal at the provider and the automatic purchase of credits end, and the new owner is told " +
                "what to do to keep it. One the new owner had already saved becomes the principal.",
            body: { type: "object", properties: { previous_owner_role: { type: "string" } } },
            example: { previous_owner_role: "member" },
            response: ORGANIZATION_MEMBER,
        });
        const memberExample = { id: 7, organization_id: "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70", user_id: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", first_name: "Example", last_name: "Member",
                                email: "member@example.com", role_code: "member",
                                status: "active", suspended_reason: null, added_by: null, last_used_at: null, created_date: "2026-01-15T10:30:00.000Z", updated_date: "2026-01-15T10:30:00.000Z" };
        this.describe("get", `${base}/get_all`, {
            summary: "The members of the active organization, with their name and email (searched, sorted and paged in the database)",
            description: "Each row has first_name, last_name and email of the account (null when it no longer exists). ?q searches first_name, last_name and email " +
                "(each one on its own). ?sort= takes id, user_id, role_code, status, last_used_at, created_date, name (first name, then last name) or email. " +
                "Without ?status= only the active and suspended members are listed (the total and the pages count only them); ?status=removed lists the " +
                "removed ones (the history). A suspended member carries suspended_reason: plan_limit when the plan of the company shrank (it comes back by " +
                "itself when the plan grows, the last suspended first), null when a person suspended it. Needs organization.member_read.",
            response: { type: "array", items: ORGANIZATION_MEMBER }, responseExample: [memberExample] });
        this.describe("get", `${base}/get`, { summary: "One member of the active organization", response: ORGANIZATION_MEMBER, responseExample: memberExample });
        this.describe("post", `${base}/add`, {
            summary: "Add an existing account (by user_id or email) as a member with a role, without an invitation (off by default)",
            description: "Off by default (TENANCY.MEMBERS_DIRECT_ADD = false): the route answers 404 like one that does not exist, for everyone including the owner and the " +
                "super admin, before reading the body or looking up any account. The default is off because the person does not agree to join, " +
                "their name and email become visible to the members of the company, and a 404 not_found against 200 tells whether an email has an account. " +
                "People join with POST /organization_invitation/add and accept it. Turn it on only where the company owns the accounts (an internal tool): then it works " +
                "as follows. Needs organization.member_manage; the role must be one the caller can give, below its own level; a removed member comes back; " +
                "the seats of the plan apply (402 seats_limit); the audit event carries via \"direct\". An unknown user_id or email answers 404 not_found. " +
                "GET /app/capabilities tells it in saas.members_direct_add.",
            errors: [402],
            body: {
                type: "object", required: ["role_code"],
                description: "The account is named by user_id or by email (one of them)",
                properties: {
                    user_id: { type: "string", description: "The id of an existing account" },
                    email: { type: "string", format: "email", description: "The email of an existing account" },
                    role_code: { type: "string", description: "A role the caller may give (below its own level; GET /organization_role/get_all)" },
                },
            },
            example: { email: "owner@example.com", role_code: "member" },
            response: ORGANIZATION_MEMBER, responseExample: memberExample });
        this.describe("put", `${base}/edit`, {
            summary: "Change the role or the state of a member (its sessions in the organization end)",
            description: "Needs organization.member_manage. A suspended member gives its seat back, so bringing it back (status active) needs a free one in the plan: " +
                "402 with reason seats_limit, metric members, limit, used (members and invitations), plan, upgrade_available and per_seat (true: more seats can be bought, POST /me/subscription/seats) when there is none (TENANCY.SEATS with the module billing).",
            errors: [402],
            body: {
                type: "object", minProperties: 1,
                properties: {
                    role_code: { type: "string", description: "A role the caller may give (below its own level)" },
                    status: { type: "string", enum: ["active", "suspended"], description: "suspended keeps the row but ends the access; removing is DELETE /organization_member/delete. " +
                              "A state set here clears suspended_reason: the plan never brings that member back by itself" },
                },
            },
            example: { status: "suspended" },
            response: ORGANIZATION_MEMBER, responseExample: memberExample });
        this.describe("delete", `${base}/delete`, { summary: "Remove a member (the row stays as removed)", response: ORGANIZATION_MEMBER, responseExample: { ...memberExample, status: "removed" } });
        this.router.delete(`${base}/delete`, (req: Request, res: Response) =>
            controller().removeMember(this.handler(req, res, "deleteOrganizationMember", MEMBER_MANAGE)));
    }
}

export default OrganizationMemberRoutes;
