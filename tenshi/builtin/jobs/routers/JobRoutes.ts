import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import JobController from "@TenshiJS/builtin/jobs/controllers/JobController";
import { JOB_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** Permission module of the queue (only the administrator has it). */
export const JOB_MODULE = "JOB";

/**
 * The durable job queue, for the administrator (module JOB):
 *
 *   GET  /jobs?status=&type=&queue=&from=&to=&page=&size=   the jobs, the newest first   (GET_ALL)
 *   GET  /jobs/:id                                          one job, with its last error   (GET_BY_ID)
 *   POST /jobs/:id/retry                                    a dead job runs again          (UPDATE)
 *   POST /jobs/:id/cancel                                   a pending job never runs       (UPDATE)
 *
 * The payload is shown with the sensitive fields masked (AUDIT.MASK_FIELDS).
 */
class JobRoutes extends GenericRoutes {
    constructor() {
        super(new JobController(), "/jobs");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).isValidateRole(JOB_MODULE).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as JobController;

        // Phase 4: the tasks a person started, for every signed-in person (no permission: only their own)
        this.router.get("/me/jobs", (req: Request, res: Response) =>
            controller().mine(new RequestHandlerBuilder(res, req).setMethod("listMyJobs").build()));
        this.describe("get", "/me/jobs", {
            summary: "My tasks: what I started (imports, exports, reports), in words, the newest first",
            description: "Only the tasks started in the company of the session (outside a company, the ones started outside one); never the jobs of the "
                + "system (emails, webhooks) or of other people. state: waiting (retrying: true when it failed and tries again by itself), working, done, "
                + "failed (reason: what happened, in words a person can act on; null when the queue knows only a technical error) or canceled. kind: "
                + "import, export, report... (task when the module did not say). result: small counts ({ rows, added, failed } for an import); link: "
                + "what it made ({ kind: \"import\", id }).",
            paged: true,
            query: { state: { type: "string", enum: ["waiting", "working", "done", "failed", "canceled"], description: "Only the tasks in this state" } },
            responseExample: [{
                id: 81, kind: "import", title: "customers.csv", state: "done", retrying: false, reason: null,
                result: { rows: 123, added: 120, failed: 3 }, link: { kind: "import", id: 12 },
                created_date: "2026-12-20T15:00:00.000Z", finished_at: "2026-12-20T15:00:09.000Z",
            }],
        });

        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "listJobs")));
        this.describe("get", base, {
            summary: "The jobs of the queue, the newest first",
            description: "state filters by the state in words (waiting = pending or failed, working, done, failed = dead, canceled); organization_id by the "
                + "company a task was started in. Each job also says who started it (started_by, its name) and in which company (organization), "
                + "and its state in words with what its work gave (kind, state, retrying, reason, result).",
            paged: true, list: JOB_LIST,
            query: {
                state: { type: "string", enum: ["waiting", "working", "done", "failed", "canceled"], description: "Only the jobs in this state (in words)" },
                organization_id: { type: "string", format: "uuid", description: "Only the tasks started in this company" },
            },
        });
        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getJob")));
        this.router.post(`${base}/:id/retry`, (req: Request, res: Response) => controller().retry(this.handler(req, res, "retryJob")));
        this.router.post(`${base}/:id/cancel`, (req: Request, res: Response) => controller().cancel(this.handler(req, res, "cancelJob")));
        this.describe("post", `${base}/:id/retry`, { noBody: true, summary: "Put a failed or dead job back in the queue" });
        this.describe("post", `${base}/:id/cancel`, { noBody: true, summary: "Cancel a job that has not started" });
    }
}

export default JobRoutes;
