import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import AgencyController from "@TenshiJS/builtin/organization/controllers/AgencyController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import {
    AGENCY_ACCESS, AGENCY_LEFT, AGENCY_RULE, CLIENT_ASSIGNMENT, CLIENT_OVERVIEW, CLIENT_WORKSPACE, ENTERABLE_CLIENT, POSSIBLE_OWNER,
} from "@TenshiJS/builtin/organization/AgencySchemas";

/**
 * The agency shape (TENANCY.SUB_ACCOUNTS; multi-tenant only). An AGENCY is a company with client workspaces; a workspace is a company of its
 * own (parent_id = the agency). With the switch off every route answers 404 sub_accounts_off; on a client workspace the routes of the agency
 * answer 404 not_found (a workspace has no clients, an agency is never a client).
 *
 *   GET    /organization/clients                      the workspaces of the active company                          (organization.client_read)
 *   POST   /organization/clients          { name }    create a workspace (no members; the rules decide who enters)   (organization.client_manage)
 *   GET    /organization/clients/overview             grouped numbers of the workspaces (read only, paged)          (organization.client_read)
 *   GET    /organization/agency_rules                 the rules of the team access                                   (organization.client_read)
 *   PUT    /organization/agency_rules                 { agency_role, client_role, scope? }                           (organization.client_manage)
 *   DELETE /organization/agency_rules?agency_role=    remove a rule                                                  (organization.client_manage)
 *   GET    /organization/clients/:id/assignments      the people assigned to a workspace                             (organization.client_read)
 *   POST   /organization/clients/:id/assignments      { user_id }                                                    (organization.client_manage)
 *   DELETE /organization/clients/:id/assignments?user_id=                                                            (organization.client_manage)
 *   GET    /organization/clients/:id/possible_owners  the people of the client it can be handed over to              (organization.client_transfer)
 *   POST   /organization/clients/:id/transfer         { email | user_id, confirm }: hand it over to a member of it     (organization.client_transfer)
 *   POST   /organization/clients/:id/pause            (2.1p) nobody enters it, it does not count against the plan      (organization.client_manage)
 *   POST   /organization/clients/:id/resume           (2.1p) active again, when the plan has room (402 otherwise)      (organization.client_manage)
 *   GET    /me/client_workspaces                      the workspaces the person may enter through their agency        (any JWT)
 *   GET    /organization/agency_access                what the agency may do here after a transfer (the client)       (organization.transfer)
 *   PUT    /organization/agency_access                { role_code }: the agency stays as a collaborator               (organization.transfer)
 *   DELETE /organization/agency_access                the agency leaves for good                                      (organization.transfer)
 */
class AgencyRoutes extends GenericRoutes {

    constructor() {
        super(new AgencyController(), "/organization");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as AgencyController;
        const { CLIENT_READ, CLIENT_MANAGE, CLIENT_TRANSFER, TRANSFER } = ORGANIZATION_PERMISSIONS;

        this.router.get(`${base}/clients`, (req: Request, res: Response) => controller().listClients(this.handler(req, res, "listClientWorkspaces", CLIENT_READ)));
        this.router.post(`${base}/clients`, (req: Request, res: Response) => controller().createClient(this.handler(req, res, "createClientWorkspace", CLIENT_MANAGE)));
        this.router.get(`${base}/clients/overview`, (req: Request, res: Response) => controller().overview(this.handler(req, res, "overviewClientWorkspaces", CLIENT_READ)));
        this.router.get(`${base}/agency_rules`, (req: Request, res: Response) => controller().listRules(this.handler(req, res, "listAgencyRules", CLIENT_READ)));
        this.router.put(`${base}/agency_rules`, (req: Request, res: Response) => controller().setRule(this.handler(req, res, "setAgencyRule", CLIENT_MANAGE)));
        this.router.delete(`${base}/agency_rules`, (req: Request, res: Response) => controller().removeRule(this.handler(req, res, "removeAgencyRule", CLIENT_MANAGE)));
        this.router.get(`${base}/clients/:id/assignments`, (req: Request, res: Response) => controller().listAssignments(this.handler(req, res, "listClientAssignments", CLIENT_READ)));
        this.router.post(`${base}/clients/:id/assignments`, (req: Request, res: Response) => controller().assign(this.handler(req, res, "assignClientWorkspace", CLIENT_MANAGE)));
        this.router.delete(`${base}/clients/:id/assignments`, (req: Request, res: Response) => controller().unassign(this.handler(req, res, "unassignClientWorkspace", CLIENT_MANAGE)));
        this.router.get(`${base}/clients/:id/possible_owners`, (req: Request, res: Response) => controller().possibleOwners(this.handler(req, res, "listClientPossibleOwners", CLIENT_TRANSFER)));
        this.router.post(`${base}/clients/:id/transfer`, (req: Request, res: Response) => controller().transfer(this.handler(req, res, "transferClientWorkspace", CLIENT_TRANSFER)));
        this.router.post(`${base}/clients/:id/pause`, (req: Request, res: Response) => controller().pause(this.handler(req, res, "pauseClientWorkspace", CLIENT_MANAGE)));
        this.router.post(`${base}/clients/:id/resume`, (req: Request, res: Response) => controller().resume(this.handler(req, res, "resumeClientWorkspace", CLIENT_MANAGE)));
        this.router.get(`/me/client_workspaces`, (req: Request, res: Response) => controller().myClients(this.handler(req, res, "listMyClientWorkspaces", null)));
        this.router.get(`${base}/agency_access`, (req: Request, res: Response) => controller().accessOf(this.handler(req, res, "getAgencyAccess", TRANSFER)));
        this.router.put(`${base}/agency_access`, (req: Request, res: Response) => controller().keepAgency(this.handler(req, res, "keepAgencyAccess", TRANSFER)));
        this.router.delete(`${base}/agency_access`, (req: Request, res: Response) => controller().dismissAgency(this.handler(req, res, "dismissAgencyAccess", TRANSFER)));

        const agencyId = "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70";
        const clientId = "5a7c9e11-2b3d-4f60-8a1b-c2d3e4f50617";
        const userId = "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f";
        const pathId = { type: "string", format: "uuid", description: "The id of the client workspace (a company whose agency is the active one)" };
        const off = "With TENANCY.SUB_ACCOUNTS off it answers 404 reason sub_accounts_off; on a client workspace it answers 404 not_found. ";
        const workspace = { id: clientId, name: "Example Bakery", status: "active", slug: "example-bakery-5a7c", transferred: false, collaborator_role: null,
                            paused: false, paused_reason: null, created_date: "2026-01-15T10:30:00.000Z" };
        const rule = { agency_role: "member", client_role: "member", scope: "assigned", updated_by: userId, updated_date: "2026-01-15T10:30:00.000Z" };
        const assignment = { user_id: userId, first_name: "Example", last_name: "Member", email: "member@example.com", assigned_by: userId, created_date: "2026-01-15T10:30:00.000Z" };
        const access = { agency_name: "Example Agency", state: "collaborator", collaborator_role: "member", transferred_at: "2026-02-01T09:00:00.000Z" };

        this.describe("get", `${base}/clients`, {
            summary: "The client workspaces of the active company (an agency), by name, paged",
            description: off + "Needs organization.client_read. The workspaces that were handed over show transferred true and the role the client left to the agency. " +
                "A paused one shows paused true and paused_reason (plan_limit: the plan of the agency shrank and it comes back by itself when the plan grows; manual: a person paused it).",
            paged: true, response: { type: "array", items: CLIENT_WORKSPACE }, responseExample: [workspace],
        });
        this.describe("post", `${base}/clients`, {
            summary: "Create a client workspace: a company of its own that belongs to the agency",
            description: off + "Needs organization.client_manage. The workspace starts with NO members and no owner: the rules of the agency (PUT /organization/agency_rules) decide who of the team enters. " +
                "With the first workspace of an agency that has no rule, the system writes the rule of the owner role (owner -> the admin role, every workspace; audited with via system_default) " +
                "unless TENANCY.AGENCY_OWNER_ACCESS is \"none\". With billing on, the plan limit client_workspaces " +
                "caps them (paused ones do not count): a plan without that limit allows none, and the refusal is 402 reason client_workspaces_limit with limit, used, plan and upgrade_available. " +
                "Without billing, TENANCY.MAX_CLIENT_WORKSPACES does.",
            errors: [402],
            body: { type: "object", required: ["name"], properties: { name: { type: "string", minLength: 1, maxLength: 150 } } },
            example: { name: "Example Bakery" }, response: CLIENT_WORKSPACE, responseExample: workspace,
        });
        this.describe("get", `${base}/clients/overview`, {
            summary: "Read-only overview of the client workspaces: members, state, plan and subscription, with totals",
            description: off + "Needs organization.client_read. It only counts the children of THIS agency. totals is over all of them; items is the page. members.used / limit is the main usage " +
                "(the limits of the plan are per workspace). With billing parent the plan shown is the one of the agency and covered_by_agency is true. " +
                "Each workspace is in exactly one number of totals.by_status: active counts only the ones that work (a paused one counts in paused, never in active), so the numbers add up to clients.",
            paged: true, response: CLIENT_OVERVIEW,
            responseExample: {
                totals: { clients: 1, by_status: { active: 1, paused: 0, suspended: 0, closed: 0 }, paused: 0, members: 3, by_plan: [{ plan_code: "agency", plan_name: "Agency", count: 1 }] },
                items: [{ id: clientId, name: "Example Bakery", status: "active", transferred: false, covered_by_agency: true, members: { used: 3, limit: 10 },
                          plan: { code: "agency", name: "Agency" }, subscription_status: null, paused: false, paused_reason: null, created_date: "2026-01-15T10:30:00.000Z" }],
            },
        });
        this.describe("get", `${base}/agency_rules`, {
            summary: "The rules of the team access: which role of the agency enters the client workspaces with which role",
            description: off + "Needs organization.client_read. Nothing is copied into the workspaces: the role is worked out when the person enters.",
            response: { type: "array", items: AGENCY_RULE }, responseExample: [rule],
        });
        this.describe("put", `${base}/agency_rules`, {
            summary: "Set the rule of a role of the agency (creates it or changes it); the sessions of the people it covers inside the workspaces end",
            description: off + "Needs organization.client_manage. Anti-escalation: agency_role must be below your level (the owner may also write the rule of the owner role), client_role is a role the " +
                "companies may give, below your level, with no permission you lack, and never the owner (403 forbidden_level, permission_not_held, not_assignable). scope all (every workspace) needs you to reach every workspace; " +
                "assigned (the default) only the workspaces the person is assigned to.",
            body: { type: "object", required: ["agency_role", "client_role"], properties: {
                agency_role: { type: "string" }, client_role: { type: "string" }, scope: { type: "string", enum: ["all", "assigned"] } } },
            example: { agency_role: "member", client_role: "member", scope: "assigned" }, response: { type: "array", items: AGENCY_RULE }, responseExample: [rule],
        });
        this.describe("delete", `${base}/agency_rules`, {
            summary: "Remove the rule of a role of the agency: the people it covered lose the access to the workspaces at once",
            description: off + "Needs organization.client_manage. The row stays as removed (history).",
            query: { agency_role: { type: "string", description: "The role of the agency whose rule goes" } }, queryRequired: ["agency_role"],
            response: { type: "array", items: AGENCY_RULE }, responseExample: [],
        });
        this.describe("get", `${base}/clients/:id/assignments`, {
            summary: "The people of the agency assigned to a client workspace",
            description: off + "Needs organization.client_read. Only used by the rules with scope assigned.",
            path: { id: pathId }, paged: true, response: { type: "array", items: CLIENT_ASSIGNMENT }, responseExample: [assignment],
        });
        this.describe("post", `${base}/clients/:id/assignments`, {
            summary: "Assign a person of the agency to a client workspace",
            description: off + "Needs organization.client_manage. The person must be an active member of the agency, below your level, and not yourself; you must be able to enter the workspace yourself " +
                "(an unknown workspace, or one you cannot enter, answers 404). Assigning again is harmless. Answers the people assigned.",
            path: { id: pathId },
            body: { type: "object", required: ["user_id"], properties: { user_id: { type: "string", format: "uuid" } } },
            example: { user_id: userId }, paged: true, response: { type: "array", items: CLIENT_ASSIGNMENT }, responseExample: [assignment],
        });
        this.describe("delete", `${base}/clients/:id/assignments`, {
            summary: "Remove the assignment of a person: their sessions in that workspace end at once",
            description: off + "Needs organization.client_manage. The person keeps the access that a rule with scope all gives them. Answers the people still assigned.",
            path: { id: pathId }, query: { user_id: { type: "string", format: "uuid" } }, queryRequired: ["user_id"],
            paged: true, response: { type: "array", items: CLIENT_ASSIGNMENT }, responseExample: [],
        });
        this.describe("get", `${base}/clients/:id/possible_owners`, {
            summary: "The people a client workspace can be handed over to",
            description: off + "Needs organization.client_transfer (the owner of the agency). The active members of the workspace with an active account who are not people of the agency, by name: " +
                "send one of them as user_id to POST /organization/clients/{id}/transfer. An empty list means that nobody of the client accepted an invitation yet. " +
                "409 client_already_transferred after the hand-over: its people are not the agency's to see any more.",
            path: { id: pathId }, paged: true, response: { type: "array", items: POSSIBLE_OWNER },
            responseExample: [{ user_id: userId, first_name: "Berta", last_name: "Baker", email: "baker@example.com" }],
        });
        this.describe("post", `${base}/clients/:id/transfer`, {
            summary: "Hand a client workspace over to its client: a person of the client becomes its owner",
            description: off + "Needs organization.client_transfer (the owner of the agency). confirm must be the exact name of the workspace (written confirmation, 400 otherwise). The new owner is named by email or user_id " +
                "(as in POST /organization_member/add) and must already be an ACTIVE MEMBER of the workspace, with a direct membership (invite them first): else 400 " +
                "reason not_a_member, the same answer for a person who is not a member and for an email that has no account (it never tells which accounts exist); " +
                "a person of the agency answers 400 reason agency_member. Their membership becomes the owner's; 409 organization_limit when they own " +
                "TENANCY.MAX_OWNED_ORGANIZATIONS companies already. Nothing is deleted. The agency has NO access until the new owner decides (PUT or DELETE /organization/agency_access): its team's sessions in the workspace end now. " +
                "From then on the workspace is not covered by the subscription of the agency (it uses its own plan, or the default), does not count against client_workspaces and no longer inherits the brand of the agency. " +
                "The cards the agency saved in it are removed and never charged again: a plan it paid goes on until the day it is paid, and the new owner is told what to do to keep it. " +
                "A paused workspace can be handed over: the transfer resumes it.",
            path: { id: pathId },
            body: {
                type: "object", required: ["confirm"], properties: {
                    email: { type: "string", format: "email", description: "The email of the new owner, an active member of the workspace (send this or user_id)" },
                    user_id: { type: "string", format: "uuid", description: "The id of the new owner, an active member of the workspace (send this or email)" },
                    confirm: { type: "string", description: "The exact name of the workspace" },
                },
            },
            example: { email: "baker@example.com", confirm: "Example Bakery" }, response: CLIENT_WORKSPACE, responseExample: { ...workspace, transferred: true },
        });
        this.describe("post", `${base}/clients/:id/pause`, {
            summary: "Pause a client workspace: nobody enters it, it does not count against client_workspaces, and nothing is deleted",
            description: off + "Needs organization.client_manage and being able to enter the workspace (the owner of the agency, or a rule that reaches it; else 404). " +
                "Every session inside ends (its members and the agency team; a refresh answers 401 workspace_paused) and switching into it answers 409 workspace_paused. " +
                "paused_reason is manual: it never comes back by itself. The agency can still hand it over (that resumes it) or close it (DELETE /organization/delete?id=). " +
                "409 workspace_paused when it is paused already, client_already_transferred when it was handed over, organization_closed when it is closed.",
            noBody: true, path: { id: pathId },
            response: CLIENT_WORKSPACE, responseExample: { ...workspace, paused: true, paused_reason: "manual" },
        });
        this.describe("post", `${base}/clients/:id/resume`, {
            summary: "Resume a paused client workspace (paused by hand or by the plan)",
            description: off + "Needs organization.client_manage and being able to enter the workspace. It needs a free client workspace in the plan of the agency: " +
                "402 client_workspaces_limit otherwise (pause another one first, or move to a plan with more). Its members are then fitted to the plan like any company. " +
                "409 workspace_not_paused when it is not paused.",
            noBody: true, path: { id: pathId }, errors: [402],
            response: CLIENT_WORKSPACE, responseExample: workspace,
        });
        this.describe("get", `/me/client_workspaces`, {
            summary: "The client workspaces the person may enter through the agencies they belong to",
            description: "Any JWT. Only what the rules of the agencies reach (scope all, or assigned and the person is assigned), and, after a transfer, only the workspaces whose client kept the agency. " +
                "Enter one with POST /me/organization { organization_id }: the entry is audited. A paused one is listed with paused true (entering it answers 409 workspace_paused). " +
                "404 sub_accounts_off with the switch off.",
            paged: true, response: { type: "array", items: ENTERABLE_CLIENT },
            responseExample: [{ id: clientId, name: "Example Bakery", status: "active", agency_id: agencyId, agency_name: "Example Agency", agency_role: "member", client_role: "member", paused: false }],
        });
        this.describe("get", `${base}/agency_access`, {
            summary: "Client side: what the agency that handed this workspace over may do in it",
            description: off + "Needs organization.transfer (the owner of the workspace). 404 not_found when the workspace was not handed over by an agency. state pending: the agency has no access until the owner decides.",
            response: AGENCY_ACCESS, responseExample: access,
        });
        this.describe("put", `${base}/agency_access`, {
            summary: "Client side: the agency stays as a collaborator with this role at most",
            description: off + "Needs organization.transfer. role_code is a role the owner may give a member (never the owner). The agency team enters with the lower of the role of its rule and this one. The sessions of the team end.",
            body: { type: "object", required: ["role_code"], properties: { role_code: { type: "string" } } },
            example: { role_code: "member" }, response: AGENCY_ACCESS, responseExample: access,
        });
        this.describe("delete", `${base}/agency_access`, {
            summary: "Client side: the agency leaves this workspace for good",
            description: off + "Needs organization.transfer. The workspace becomes a normal company that depends on no agency. Nothing is deleted; the sessions of the agency team in it end.",
            response: AGENCY_LEFT, responseExample: { left: true },
        });
    }
}

export default AgencyRoutes;
