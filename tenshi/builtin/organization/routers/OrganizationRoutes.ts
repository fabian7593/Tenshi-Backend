import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import OrganizationDTO from "@TenshiJS/builtin/organization/dtos/OrganizationDTO";
import OrganizationController from "@TenshiJS/builtin/organization/controllers/OrganizationController";
import { ORGANIZATION_PERMISSIONS } from "@TenshiJS/builtin/organization/OrganizationPermissions";
import { ORGANIZATION_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { CLOSE_PREVIEW, CLOSE_RESULT, CLOSE_UNDO, LEAVE_RESULT, MY_ORGANIZATION, ORGANIZATION, ORGANIZATION_LIST_ROW } from "@TenshiJS/builtin/organization/OrganizationSchemas";

/**
 * The organizations (multi-tenant,; made with the generator of automation/, then adapted).
 * They answer only with TENANCY.MODE = "multi" (404 in single mode).
 *
 *   GET    /organization/get_all          every organization of the platform           (organization.get_all)
 *   POST   /organization/add              { name }: create one, the user is its owner   (organization.create)
 *   PUT    /organization/edit?id=         { name }: rename the active organization; ?id= of another one: the super admin only (organization.update)
 *   DELETE /organization/delete?id=       close the active organization (data stays; on the last paid day if a period is paid ahead) (organization.close)
 *   GET    /organization/close_preview?id=  what closing would do, changing nothing    (organization.close)
 *   POST   /organization/close_undo?id=     undo a scheduled closing                    (organization.close)
 *   GET    /me/organizations              where the user is an active member            (any JWT)
 *   GET    /me/organizations/by-domain?host=  the ones that open at a custom domain     (any JWT)
 *   POST   /me/organization               { organization_id | null }: new tokens there  (any JWT)
 */
class OrganizationRoutes extends GenericRoutes {

    constructor() {
        super(new OrganizationController(), "/organization");
    }

    private handler(req: Request, res: Response, method: string, permission: string | null = null): RequestHandler {
        const builder = new RequestHandlerBuilder(res, req).setAdapter(new OrganizationDTO(req)).setMethod(method);
        if (permission !== null) builder.requirePermission(permission);
        return builder.build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as OrganizationController;

        // 2.1p: its own query (the kind, the owners and their email are not columns of the table); the spec still names its sort, q and filters
        this.router.get(`${base}/get_all`, async (req: Request, res: Response) => {
            const requestHandler: RequestHandler =
                new RequestHandlerBuilder(res, req)
                    .setAdapter(new OrganizationDTO(req))
                    .setMethod("getOrganizations")
                    .setListQuery(ORGANIZATION_LIST)
                    .requirePermission(ORGANIZATION_PERMISSIONS.LIST)
                    .isLogicalDelete()
                    .build();
            controller().listAll(requestHandler);
        });

        this.router.post(`${base}/add`, (req: Request, res: Response) =>
            // An account action: the service checks organization.create against the PLATFORM role, not the role in the active company
            controller().create(this.handler(req, res, "insertOrganization")));
        this.router.put(`${base}/edit`, (req: Request, res: Response) =>
            controller().rename(this.handler(req, res, "updateOrganization", ORGANIZATION_PERMISSIONS.UPDATE)));
        this.router.delete(`${base}/delete`, (req: Request, res: Response) =>
            controller().close(this.handler(req, res, "closeOrganization", ORGANIZATION_PERMISSIONS.CLOSE)));

        this.router.get(`${base}/close_preview`, (req: Request, res: Response) =>
            controller().closePreview(this.handler(req, res, "previewClosingOrganization", ORGANIZATION_PERMISSIONS.CLOSE)));
        this.router.post(`${base}/close_undo`, (req: Request, res: Response) =>
            controller().closeUndo(this.handler(req, res, "undoClosingOrganization", ORGANIZATION_PERMISSIONS.CLOSE)));

        const orgExample = { id: "0e6c1f0a-5b1d-4c0e-8f2a-9b3d4c5e6f70", name: "Example Inc.", status: "active", created_by: "7d1b0a52-3c1e-4f5a-9d1e-0a1b2c3d4e5f",
                             closed_date: null, closing_at: null, suspended_at: null, suspended_reason: null, created_date: "2026-01-15T10:30:00.000Z", updated_date: "2026-01-15T10:30:00.000Z" };
        this.describe("get", `${base}/get_all`, {
            summary: "Every organization of the platform, with its members, plan, subscription state, credit balance, owner and kind",
            description: "The numbers are read with grouped queries for the page (never one per row). credit_balance is only present when the credits module is on. ?status= takes active, suspended or closed; suspended_at and suspended_reason say when and why the platform suspended a company. " +
                "2.1p: owner is the oldest active owner (null when it has none) and owners_count how many it has; kind is what the company really is (agency, client or standard), with its agency and paused. " +
                "?kind= filters by kind (an unknown value is ignored, with a Warning header); ?q= searches the name and the email of its active owners. Without ?sort= the newest first. " +
                "The members of one company: GET /organization/console/:id/members.",
            query: { kind: { type: "string", enum: ["standard", "agency", "client"], description: "Only the companies of this kind" } },
            paged: true, response: { type: "array", items: ORGANIZATION_LIST_ROW },
            responseExample: [{ ...orgExample, members_count: 4, plan_code: "pro", plan_name: "Pro", subscription_status: "active", seats: null, credit_balance: 120,
                                owner: { id: orgExample.created_by, name: "Example Owner", email: "owner@example.com" }, owners_count: 1, kind: "standard", agency: null, paused: false, on_hold: false }],
        });
        this.describe("post", `${base}/add`, { summary: "Create an organization (its creator becomes its owner)", response: ORGANIZATION, responseExample: orgExample });
        this.describe("put", `${base}/edit`, {
            summary: "Rename the active organization (the super admin may rename any one with ?id=)",
            description: "Without ?id= it renames the active organization. With the id of another one only the platform super admin may: anyone else gets 404 not_found, like close_preview. The audit event says via platform when the super admin renames another company. A closed company cannot be renamed (409 organization_closed).",
            query: { id: { type: "string", format: "uuid", description: "The organization to rename; omit it for the active one" } },
            response: ORGANIZATION, responseExample: orgExample,
        });
        this.describe("get", `/me/organizations`, {
            summary: "The organizations where the user is an active member",
            description: "A company the platform suspended is listed with status suspended (switching into it answers 403 organization_suspended); suspended_reason is told to its owner only. " +
                "kind (agency, client or standard) and agency say what kind of company it is for this person; when any is agency the web also calls GET /me/client_workspaces. " +
                "paused: a paused client workspace (switching into it answers 409 workspace_paused). With on_hold=true the companies that suspended this person come at the end, " +
                "with on_hold: true: for a screen that says why they cannot enter, never a way in.",
            query: { on_hold: { type: "boolean", description: "true: also the companies that suspended this person" } },
            response: { type: "array", items: MY_ORGANIZATION },
            responseExample: [{ organization_id: orgExample.id, name: "Example Inc.", role_code: "owner", role_name: "Owner", last_used_at: "2026-12-01T09:00:00.000Z", current: true,
                                status: "active", suspended_reason: null, kind: "agency", agency: null, paused: false, on_hold: false }],
        });
        this.describe("get", `/me/organizations/by-domain`, {
            summary: "The organizations of the user that open at a host (a custom domain)",
            description: "The rows of GET /me/organizations, with the same values, of the company whose custom domain is host and of the client workspaces that company's brand covers now. " +
                "An empty list: the domain works and the person has no company there (a workspace handed over has left it). The answer never says whose domain it is nor that there is an agency. " +
                "The same 404 (reason not_found) as GET /public/branding/by-domain when the host opens no company, whatever the reason. The client workspaces an agency team enters are in " +
                "GET /me/client_workspaces. A port in host is ignored. Never cached (Cache-Control: private, no-store).",
            query: { host: { type: "string", description: "The host of the request (app.acme.com)" } }, queryRequired: ["host"],
            response: { type: "array", items: MY_ORGANIZATION },
            responseExample: [{ organization_id: orgExample.id, name: "Example Inc.", role_code: "member", role_name: "Member", last_used_at: "2026-12-01T09:00:00.000Z", current: true,
                                status: "active", suspended_reason: null, kind: "standard", agency: null, paused: false, on_hold: false }],
        });
        this.describe("delete", `${base}/delete`, {
            summary: "Close the organization: on the last paid day when a period is paid ahead, at once otherwise",
            description: "With a paid period left the answer has status closing_scheduled and closes_at: the recurring charges stop now, " +
                "everyone keeps working until that day and the owner can undo it (POST /organization/close_undo). Without one (trial, free plan, " +
                "past_due, lifetime) it closes at once (status closed, the sessions end, the credits left are lost). Nothing is ever deleted. " +
                "Look first at GET /organization/close_preview. With ?id= of a PAUSED client workspace its agency still owns, the agency (its active " +
                "company) closes it from outside (2.1p: nobody can enter a paused workspace); any other company of someone else answers 404.",
            response: CLOSE_RESULT,
            responseExample: { id: orgExample.id, status: "closing_scheduled", closes_at: "2026-12-31T23:59:59.000Z", sessions_ended: 0, credits_lost: 0 },
        });
        this.describe("get", `${base}/close_preview`, {
            summary: "What closing the organization would do (changes nothing)",
            description: "Query id is the organization. closing is now or at_period_end; closes_at is the last paid day; credits_lost is null when the credits module is off.",
            response: CLOSE_PREVIEW,
            responseExample: {
                organization_id: orgExample.id, closing: "at_period_end", reason: "paid_period", closes_at: "2026-12-31T23:59:59.000Z",
                paid_until: "2026-12-31T23:59:59.000Z", recurring_charge_active: true, credits_lost: 120, members_losing_access: 4,
                plan_code: "pro", subscription_status: "active", already_scheduled: false,
            },
        });
        this.describe("post", `${base}/close_undo`, {
            summary: "Undo a scheduled closing (the subscription it stopped goes on)",
            description: "Query id is the organization. 409 (reason closing_not_scheduled) when nothing is scheduled.",
            response: CLOSE_UNDO,
            responseExample: { id: orgExample.id, status: "active", subscription_resumed: true },
        });

        this.router.get(`/me/organizations`, (req: Request, res: Response) =>
            controller().myOrganizations(this.handler(req, res, "myOrganizations")));
        this.router.get(`/me/organizations/by-domain`, (req: Request, res: Response) =>
            controller().myOrganizationsByDomain(this.handler(req, res, "myOrganizationsByDomain")));
        this.router.post(`/me/organization`, (req: Request, res: Response) =>
            controller().switchOrganization(this.handler(req, res, "switchOrganization")));
        this.router.post(`/me/organization/leave`, (req: Request, res: Response) =>
            controller().leave(this.handler(req, res, "leaveOrganization")));
        this.describe("post", `/me/organization/leave`, {
            summary: "Leave a company on your own (the active one, or organization_id)",
            description: "Any member may leave; 409 (reason last_owner) for the last active owner: hand the ownership over first. Nothing is deleted: the membership stays as removed and the sessions of the person in that company end.",
            response: LEAVE_RESULT,
            responseExample: { organization_id: orgExample.id, left: true },
        });
    }
}

export default OrganizationRoutes;