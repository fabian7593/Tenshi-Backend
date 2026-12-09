import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationDTO";
import OrganizationConsoleController from "@TenshiJS/builtin/organization/controllers/OrganizationConsoleController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { CONSOLE_MEMBER, ORGANIZATION_LIST_ROW, REACTIVATE_RESULT, SUPPORT_SESSION, SUPPORT_VISIT, SUSPEND_RESULT } from "@TenshiJS/builtin/organization/OrganizationSchemas";

/**
 * The platform console of the companies (multi-tenant): the super admin reads one company, suspends and reactivates it and
 * enters it as support. They answer only with TENANCY.MODE = "multi" (404 in single mode).
 *
 *   GET  /organization/get?id=                  one company with the row of get_all (organization.get_all; anyone else only the active one, else 404)
 *   POST /organization/suspend?id=              { reason }: suspend it                   (organization.suspend)
 *   POST /organization/reactivate?id=           reactivate it                            (organization.suspend)
 *   POST /organization/support_session?id=      { reason }: enter it as support          (organization.support_access; 404 while TENANCY.SUPPORT_ACCESS is off)
 *   POST /organization/support_session/end      end the visit                            (any JWT of a visit)
 *   GET  /organization/support_visits           who entered the active company as support (organization.update)
 *   GET  /organization/console/:id/members      (2.1p) the members of any company        (organization.get_all, the platform)
 *
 * TENANCY.SUPPORT_ACCESS and TENANCY.SUPPORT_SESSION_MINUTES are deployment config, never a screen.
 */
class OrganizationConsoleRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationConsoleController(), "/organization");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setAdapter(new OrganizationDTO(req)).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationConsoleController;
        const { LIST, SUSPEND, SUPPORT_ACCESS, UPDATE } = ORGANIZATION_PERMISSIONS;

        // The route reads the id itself: the platform reads any company, everyone else only the active one (404 otherwise)
        this.router.get(`${base}/get`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getOrganization")));
        this.router.post(`${base}/suspend`, (req: Request, res: Response) => controller().suspend(this.handler(req, res, "suspendOrganization", SUSPEND)));
        this.router.post(`${base}/reactivate`, (req: Request, res: Response) => controller().reactivate(this.handler(req, res, "reactivateOrganization", SUSPEND)));
        this.router.post(`${base}/support_session`, (req: Request, res: Response) =>
            controller().startSupport(this.handler(req, res, "startSupportSession", SUPPORT_ACCESS)));
        this.router.post(`${base}/support_session/end`, (req: Request, res: Response) => controller().endSupport(this.handler(req, res, "endSupportSession")));
        this.router.get(`${base}/support_visits`, (req: Request, res: Response) => controller().visits(this.handler(req, res, "listSupportVisits", UPDATE)));
        this.router.get(`${base}/console/:id/members`, (req: Request, res: Response) => controller().members(this.handler(req, res, "listConsoleMembers", LIST)));

        const id = "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70";
        const idQuery = { id: { type: "string", format: "uuid", description: "The id of the organization" } };
        const reasonBody = { type: "object", required: ["reason"], properties: { reason: { type: "string", minLength: 3, maxLength: 500, description: "Trimmed; 3 to 500 characters" } } };

        this.describe("get", `${base}/get`, {
            summary: "One organization, with the same row as get_all (members, plan, subscription state, credits, closing and suspension)",
            description: "The platform (organization.get_all) reads any company. Anyone else may read only their active company: any other id, and an id that does not exist, answers 404 not_found (the rule of close_preview). suspended_reason is shown to the platform and to the owner of the company only.",
            query: idQuery, queryRequired: ["id"],
            response: ORGANIZATION_LIST_ROW,
            responseExample: {
                id, name: "Example Inc.", status: "suspended", created_by: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", closed_date: null, closing_at: null,
                suspended_at: "2026-12-10T08:00:00.000Z", suspended_reason: "Chargeback under review", created_date: "2026-01-15T10:30:00.000Z", updated_date: "2026-12-10T08:00:00.000Z",
                members_count: 4, plan_code: "pro", plan_name: "Pro", subscription_status: "active", credit_balance: 120,
                owner: { id: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", name: "Ana Rojas", email: "ana.rojas@example.com" }, owners_count: 1, kind: "standard", agency: null, paused: false,
            },
        });
        this.describe("get", `${base}/console/:id/members`, {
            summary: "The members of any company, for the platform console (name, email, role, state and its motive, when they joined)",
            description: "Only the platform (organization.get_all); anyone else gets 403. An id that does not exist answers 404 not_found. Without ?status= the active and suspended members " +
                "(?status=removed lists the removed ones); ?q= searches the first name, the last name and the email. The oldest first, paged. suspended_reason plan_limit: the plan of the " +
                "company shrank (2.1p). The platform sees every member, the people of an agency inside its workspaces too.",
            query: { id: { type: "string", format: "uuid", description: "The id of the organization" }, q: { type: "string" },
                     status: { type: "string", enum: ["active", "suspended", "removed"] }, page: { type: "integer" }, size: { type: "integer" } },
            queryRequired: ["id"],
            response: { type: "array", items: CONSOLE_MEMBER },
            responseExample: [{ id: 7, user_id: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f", first_name: "Ana", last_name: "Rojas", email: "ana.rojas@example.com",
                                role_code: "org_owner", role_name: "Organization owner", status: "active", suspended_reason: null, joined_at: "2026-01-15T10:30:00.000Z" }],
        });
        this.describe("post", `${base}/suspend`, {
            summary: "Suspend a company (the platform super admin)",
            description: "Every session of the company ends; switching into it answers 403 organization_suspended and sign-in and refresh skip it; its tokens get 403 organization_suspended at the door (except /me/context, /me/organizations, /me/organization and support visits). " +
                "Billing pauses (module billing): no renewal, no retry, no dunning email, no expiry; the credits are kept. A scheduled closing stays scheduled. The owner gets an email with the reason. " +
                "409 with reason already_suspended or organization_closed; 404 when the company does not exist. Nothing is deleted.",
            query: idQuery, queryRequired: ["id"], body: reasonBody, example: { reason: "Chargeback under review" },
            response: SUSPEND_RESULT,
            responseExample: { id, status: "suspended", suspended_at: "2026-12-10T08:00:00.000Z", suspended_reason: "Chargeback under review", sessions_ended: 6, billing_paused: true },
        });
        this.describe("post", `${base}/reactivate`, {
            summary: "Reactivate a suspended company (the platform super admin)",
            description: "Billing runs again and gives the paid days back: the end of the paid period moves forward by the time the company was suspended (paid until 2026-12-31, suspended 12-10, reactivated 12-15: paid until 2027-01-05). A past_due subscription stays past_due and its dunning resumes. " +
                "The owner gets an email. 409 with reason not_suspended or organization_closed; 404 when the company does not exist.",
            query: idQuery, queryRequired: ["id"],
            response: REACTIVATE_RESULT,
            responseExample: { id, status: "active", billing_resumed: true, days_given_back: 5 },
        });
        this.describe("post", `${base}/support_session`, {
            summary: "Enter a company as support (the platform super admin)",
            description: "Answers new tokens like POST /me/organization, marked as a support visit: no membership is made (no seat, not in the list of members). Inside, support has the permissions of the owner role. " +
                "Mode read (TENANCY.SUPPORT_ACCESS = read): only GET and HEAD answer; anything else is 403 support_read_only, except ending the visit and the /me switch routes. " +
                "Mode write: everything except organization.transfer and organization.close (403 support_not_allowed); every change is audited with via support and the visit id. " +
                "The visit ends at its time (TENANCY.SUPPORT_SESSION_MINUTES; a refresh after it answers 401 support_visit_ended), with POST /organization/support_session/end, or when switching company. The super admin holds one open visit at a time. " +
                "404 while TENANCY.SUPPORT_ACCESS is off; 409 organization_closed for a closed company; an active or suspended one may be visited. Both settings are deployment config, never a screen.",
            query: idQuery, queryRequired: ["id"], body: reasonBody, example: { reason: "Ticket 4821: the invoices do not load" },
            response: SUPPORT_SESSION,
            responseExample: {
                access_token: "eyJhbGciOi...", refresh_token: "eyJhbGciOi...", screens_access: ["ui.organizations"], organization_id: id, organization_role: "org_owner",
                support: { visit_id: "3f1c7a9e-6b2d-4e8a-9c41-5d7e0a2b9f10", mode: "read", reason: "Ticket 4821: the invoices do not load", until: "2026-12-10T09:00:00.000Z" },
            },
        });
        this.describe("post", `${base}/support_session/end`, {
            summary: "End the support visit of this session",
            description: "Answers new tokens without a company (like POST /me/organization with organization_id null). 409 not_in_support when the session is not a visit; 404 while TENANCY.SUPPORT_ACCESS is off. Allowed in mode read too.",
            response: { type: "object", required: ["access_token", "refresh_token", "screens_access", "organization_id", "organization_role"],
                        properties: { access_token: { type: "string" }, refresh_token: { type: "string" }, screens_access: { type: ["array", "null"], items: { type: "string" } },
                                      organization_id: { type: "null" }, organization_role: { type: "null" } } },
            responseExample: { access_token: "eyJhbGciOi...", refresh_token: "eyJhbGciOi...", screens_access: [], organization_id: null, organization_role: null },
        });
        this.describe("get", `${base}/support_visits`, {
            summary: "Who entered the active company as support, newest first",
            description: "For whoever holds organization.update in the active company. Shows the name (never the email) of who entered, the reason, the mode and the times. Paged. It stays readable while TENANCY.SUPPORT_ACCESS is off, as a history.",
            query: { page: { type: "integer" }, size: { type: "integer" } },
            response: { type: "array", items: SUPPORT_VISIT },
            responseExample: [{
                id: "3f1c7a9e-6b2d-4e8a-9c41-5d7e0a2b9f10", organization_id: id, user_name: "Ana Soporte", reason: "Ticket 4821: the invoices do not load", mode: "read",
                started_at: "2026-12-10T08:00:00.000Z", ends_at: "2026-12-10T09:00:00.000Z", ended_at: "2026-12-10T08:20:00.000Z",
            }],
        });
    }
}

export default OrganizationConsoleRoutes;
