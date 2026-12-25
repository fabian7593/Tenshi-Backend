import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import { listQueryParameters } from "@TenshiJS/generics/ListQuery";
import { LEAD_KIND, LEAD_STATUS } from "@TenshiJS/entity/Lead";
import LeadController, { LEAD_LIST } from "@TenshiJS/builtin/leads/controllers/LeadController";
import { LEAD_TEXTS } from "@TenshiJS/builtin/leads/validations/LeadValidations";

/*
    The contacts of the landing page (module leads).

      POST   /leads             the form of the landing page: no account, only the API key of the front end
      GET    /leads/get_all     the contacts (lead.get_all)
      PUT    /leads/edit?id=    where a contact is, and its notes (lead.update)
      DELETE /leads/delete?id=  removes the contact for good (lead.delete)
*/

const LEAD_EXAMPLE = {
    id: 14, kind: "demo", email: "maria@example.com", name: "Maria Rojas", company: "Corner Bakery", message: "We have 3 shops. Can we see it on Thursday?",
    language: "en", status: "new", notes: null, created_date: "2026-12-22T15:04:05.000Z", updated_date: "2026-12-22T15:04:05.000Z",
};
const ID = { id: { required: true, schema: { type: "integer" }, description: "The id of the contact" } };

export default class LeadRoutes extends GenericRoutes {
    constructor() {
        super(new LeadController(), "/leads");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole("LEAD").build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as LeadController;
        // Per visitor, on top of SERVER.RATE_LIMIT
        const limit = routeRateLimit("leads", () => config.LEADS.RATE_LIMIT);

        this.router.post(base, limit, (req: Request, res: Response) => controller().receive(new RequestHandlerBuilder(res, req).setMethod("receiveLead").build()));
        this.describe("post", base, {
            summary: "Leave an email on the landing page",
            description: "Public: it needs the API key and no account. It answers the same when that email was already there, so nobody finds out who asked. " +
                "website is a field people do not see: with something in it nothing is kept. 429 after LEADS.RATE_LIMIT.",
            body: {
                type: "object", required: ["kind", "email"],
                properties: {
                    kind: { type: "string", enum: [...LEAD_KIND], description: "demo: wants to see it with somebody; waitlist: wants to know when it opens" },
                    email: { type: "string", format: "email", maxLength: 254 },
                    name: { type: ["string", "null"], maxLength: LEAD_TEXTS.name },
                    company: { type: ["string", "null"], maxLength: LEAD_TEXTS.company },
                    message: { type: ["string", "null"], maxLength: LEAD_TEXTS.message },
                    language: { type: ["string", "null"], description: "The language of the page, to answer in it" },
                    website: { type: "string", description: "Leave it empty (it catches robots)" },
                },
            },
            example: { kind: "demo", email: "maria@example.com", name: "Maria Rojas", company: "Corner Bakery", message: LEAD_EXAMPLE.message, language: "en" },
            errors: [400, 429], responseExample: { received: true },
        });

        this.router.get(`${base}/get_all`, (req: Request, res: Response) => controller().list(this.handler(req, res, "getLeads")));
        this.describe("get", `${base}/get_all`, {
            summary: "The contacts of the landing page",
            description: "The newest first. q searches the email, the name and the company.",
            paged: true, query: listQueryParameters(LEAD_LIST), errors: [400, 403], responseExample: [LEAD_EXAMPLE],
        });

        this.router.put(`${base}/edit`, (req: Request, res: Response) => controller().edit(this.handler(req, res, "editLead")));
        this.describe("put", `${base}/edit`, {
            summary: "Say where a contact is, or write a note",
            description: "What the person wrote never changes. The audit keeps which fields changed, not the notes.",
            query: ID,
            body: {
                type: "object",
                properties: { status: { type: "string", enum: [...LEAD_STATUS] }, notes: { type: ["string", "null"], maxLength: LEAD_TEXTS.notes } },
            },
            example: { status: "contacted", notes: "Demo on Thursday at 10" },
            errors: [400, 403, 404], responseExample: { ...LEAD_EXAMPLE, status: "contacted", notes: "Demo on Thursday at 10" },
        });

        this.router.delete(`${base}/delete`, (req: Request, res: Response) => controller().remove(this.handler(req, res, "deleteLead")));
        this.describe("delete", `${base}/delete`, {
            summary: "Delete a contact for good",
            description: "The row goes, with everything about the person: use it when somebody asks you to forget them.",
            query: ID, errors: [403, 404], responseExample: { id: 14 },
        });
    }
}
