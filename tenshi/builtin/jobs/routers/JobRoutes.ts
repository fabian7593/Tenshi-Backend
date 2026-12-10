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

        this.router.get(base, (req: Request, res: Response) => controller().list(this.handler(req, res, "listJobs")));
        this.describe("get", base, { summary: "The jobs of the queue, the newest first", paged: true, list: JOB_LIST });
        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().getOne(this.handler(req, res, "getJob")));
        this.router.post(`${base}/:id/retry`, (req: Request, res: Response) => controller().retry(this.handler(req, res, "retryJob")));
        this.router.post(`${base}/:id/cancel`, (req: Request, res: Response) => controller().cancel(this.handler(req, res, "cancelJob")));
        this.describe("post", `${base}/:id/retry`, { noBody: true, summary: "Put a failed or dead job back in the queue" });
        this.describe("post", `${base}/:id/cancel`, { noBody: true, summary: "Cancel a job that has not started" });
    }
}

export default JobRoutes;
