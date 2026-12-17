import { config } from "@TenshiJS/index";
import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import { routeRateLimit } from "@TenshiJS/middlewares/RateLimitMiddleware";
import ScheduleController from "@TenshiJS/builtin/schedules/controllers/ScheduleController";
import { SCHEDULE_USE_PERMISSION } from "@TenshiJS/builtin/schedules/utils/SchedulePermissions";
import { SCHEDULE_FREQUENCIES } from "@TenshiJS/schedules/ScheduleClock";

/*
    The routes of what each person scheduled, with what each one reads and answers for the OpenAPI. The list of them is over
    the class, below.
*/

const BODY = {
    type: "object", required: ["kind", "target_id", "frequency", "time", "time_zone"],
    properties: {
        kind: { type: "string", description: "One of kinds in GET /schedules: task (a task of the AI), dashboard, or one of the application" },
        target_id: { type: "string", maxLength: 120, description: "The id of the task or of the dashboard" },
        options: { type: "object", description: "task: { values: { blank: value }, tier? }; dashboard: { period?, from?, to?, file? } (file: xlsx, pdf or pptx, it goes with the email)" },
        frequency: { type: "string", enum: [...SCHEDULE_FREQUENCIES] },
        days: { type: "array", items: { type: "integer" }, description: "weekly: one or more days, 1 (Monday) to 7 (Sunday); monthly: one day, 1 to 31 (a shorter month: its last day)" },
        time: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "The hour on the clock of time_zone" },
        time_zone: { type: "string", description: "America/Costa_Rica" },
        max_credits: { type: ["integer", "null"], minimum: 1, description: "Only a kind that spends: the most credits one time may use (default AI.AGENTS.DEFAULT_MAX_CREDITS)" },
        email: { type: "boolean", description: "Also tell me by email (default true); in the app always" },
    },
};
const EXAMPLE = {
    kind: "task", target_id: "pending-summary", options: { values: {}, tier: "standard" }, frequency: "weekly", days: [1, 3, 5], time: "18:00", time_zone: "America/Costa_Rica",
    max_credits: 50, email: true,
};
const RUN = { id: "8c1f0a52-6f1e-4d0b-9f43-0c4f1f9d2a11", status: "done", reason: null, link: "/ai/chat/4f0f0f6e-0d1a-4c55-8a7e-6a1f2b3c4d5e", credits: 12, by_hand: false,
              created_date: "2026-12-15T00:00:04.000Z", finished_date: "2026-12-15T00:00:21.000Z" };
const SCHEDULE = { id: "3", ...EXAMPLE, title: "Summary of what is pending", active: true, off_reason: null, next_run_at: "2026-12-17T00:00:00.000Z", last: RUN };

/**
 * 3.1.26, what each person scheduled (module schedules). Every route needs schedule.use and only reaches mine, in this company.
 *
 *   GET    /schedules               mine, what can be scheduled and the limits
 *   GET    /schedules/:id
 *   POST   /schedules               { kind, target_id, options?, frequency, days?, time, time_zone, max_credits?, email? }
 *   PUT    /schedules/:id           the whole schedule again
 *   PUT    /schedules/:id/active    { active }
 *   DELETE /schedules/:id
 *   POST   /schedules/:id/run       one time now
 *   GET    /schedules/:id/runs      its last times
 */
export default class ScheduleRoutes extends GenericRoutes {
    constructor() {
        super(new ScheduleController(), "/schedules");
    }

    private handler(req: Request, res: Response, method: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(SCHEDULE_USE_PERMISSION).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as ScheduleController;
        const limit = routeRateLimit("schedules", () => config.SCHEDULES.RATE_LIMIT);

        this.router.get(base, (req: Request, res: Response) => controller().getSchedules(this.handler(req, res, "getSchedules")));
        this.describe("get", base, {
            summary: "What I scheduled",
            description: "3.1.26: mine in this company, the next ones first. last: how its last time ended (status queued, running, done, waiting for an approval in link, failed or skipped; "
                + "reason: cap, no_credits, rules, no_sources, not_available, values, no_access, open, late or failed). off_reason: why the application turned it off (failures or no_access). "
                + "kinds: what can be scheduled now, whether it spends credits and the files it can send.",
            responseExample: {
                schedules: [SCHEDULE], kinds: [{ kind: "task", spends: true, files: [] }, { kind: "dashboard", spends: false, files: ["xlsx", "pdf", "pptx"] }],
                limits: { mine: 20, default_credits: 50, max_credits: 100000 },
            },
        });

        this.router.get(`${base}/:id`, (req: Request, res: Response) => controller().getSchedule(this.handler(req, res, "getSchedule")));
        this.describe("get", `${base}/:id`, { summary: "One of my schedules", errors: [404], responseExample: SCHEDULE });

        this.router.post(base, (req: Request, res: Response) => controller().addSchedule(this.handler(req, res, "addSchedule")));
        this.describe("post", base, {
            summary: "Schedule a task of the AI or a dashboard",
            description: "3.1.26: it runs by itself as me, with the permissions I have at that moment. A task is asked like pressing its card: the answer is a conversation and a change waits for "
                + "my approval there. A dashboard arrives as a notice with its link (and the file, by email). What it runs is checked now: 404 when I do not see it, 400 with the blank that is "
                + "missing. 409 (reason too_many_schedules) over SCHEDULES.MAX_PERSON. Audited (schedule.created).",
            errors: [404, 409], body: BODY, example: EXAMPLE, responseExample: SCHEDULE,
        });

        this.router.put(`${base}/:id`, (req: Request, res: Response) => controller().putSchedule(this.handler(req, res, "putSchedule")));
        this.describe("put", `${base}/:id`, {
            summary: "Change one of my schedules", description: "3.1.26: the whole schedule again; it is on from then. Audited (schedule.updated).",
            errors: [404], body: BODY, example: EXAMPLE, responseExample: SCHEDULE,
        });

        this.router.put(`${base}/:id/active`, (req: Request, res: Response) => controller().putActive(this.handler(req, res, "putScheduleActive")));
        this.describe("put", `${base}/:id/active`, {
            summary: "Turn one of my schedules on or off", errors: [404],
            body: { type: "object", required: ["active"], properties: { active: { type: "boolean" } } }, example: { active: false },
            responseExample: { ...SCHEDULE, active: false, next_run_at: null },
        });

        this.router.delete(`${base}/:id`, (req: Request, res: Response) => controller().deleteSchedule(this.handler(req, res, "deleteSchedule")));
        this.describe("delete", `${base}/:id`, {
            summary: "Delete one of my schedules", description: "3.1.26: with its history; the conversations it made stay. Audited (schedule.deleted).",
            errors: [404], responseExample: { id: "3", deleted: true },
        });

        this.router.post(`${base}/:id/run`, limit, (req: Request, res: Response) => controller().runNow(this.handler(req, res, "runSchedule")));
        this.describe("post", `${base}/:id/run`, {
            noBody: true, summary: "Run one of my schedules now",
            description: "3.1.26: one time more, also when it is off; its hours do not change. It goes to the queue: last says how it goes. 409 (reason schedule_open, with link) while the time "
                + "before did not end or waits for my approval.",
            errors: [404, 409], responseExample: { ...SCHEDULE, last: { ...RUN, status: "queued", link: null, credits: 0, by_hand: true, finished_date: null } },
        });

        this.router.get(`${base}/:id/runs`, (req: Request, res: Response) => controller().getRuns(this.handler(req, res, "getScheduleRuns")));
        this.describe("get", `${base}/:id/runs`, {
            summary: "The last times of one of my schedules", description: "3.1.26: the last 30, the newest first (SCHEDULES.HISTORY_DAYS keeps them).",
            errors: [404], responseExample: { runs: [RUN] },
        });
    }
}
