import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { Job } from "@TenshiJS/entity/Job";
import { JobRepository, JobFilters } from "@TenshiJS/queue/JobRepository";
import { dateQuery, idParam, listQueryOf, pageOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { JOB_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { JobPeople, jobToResponse, taskToResponse } from "@TenshiJS/builtin/jobs/dtos/JobDTO";
import { describeTask, TASK_STATES, TaskState } from "@TenshiJS/queue/TaskKinds";
import { currentOrganizationId } from "@TenshiJS/tenancy/TenantContext";
import { isMultiTenant } from "@TenshiJS/tenancy/Tenancy";

/** The states the listing can filter by. */
const STATUSES = ["pending", "running", "succeeded", "failed", "dead", "canceled"];

/** A state in words of the query (?state=failed), "invalid" when it is not one, null when there is none. */
function stateQuery(value: unknown): TaskState | null | "invalid" {
    const state = textQuery(value, 20);
    if (state === null) return null;
    return (TASK_STATES as string[]).includes(state) ? state as TaskState : "invalid";
}

/** A UUID of the query (?organization_id=), "invalid" when it is not one, null when there is none. */
function uuidQuery(value: unknown): string | null | "invalid" {
    const text = textQuery(value, 40);
    if (text === null) return null;
    return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(text) ? text.toLowerCase() : "invalid";
}

/*
    The admin routes of the durable queue (see JobRoutes.ts): list, read, retry a dead job, cancel a
    pending one. Every route needs the module JOB of the permissions.
*/
export default class JobController extends GenericController {

    constructor(private readonly jobs: JobRepository = new JobRepository()) {
        super(Job, jobs);
    }

    private httpExec(reqHandler: RequestHandler): HttpAction {
        return reqHandler.getResponse().locals.httpExec;
    }

    /** Role of the module JOB for [action]; answers and returns false when it is not allowed. */
    private async allowed(reqHandler: RequestHandler, action: string): Promise<boolean> {
        const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
        return (await this.validateRole(reqHandler, jwtData?.role, action, this.httpExec(reqHandler))) === true;
    }

    /** GET /jobs?status=&type=&queue=&from=&to=&page=&size= (the newest first) */
    async list(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (_jwtData, httpExec, page, size) => {
            const query = reqHandler.getRequest().query;
            const status = textQuery(query.status, 20);
            const state = stateQuery(query.state);
            const organizationId = uuidQuery(query.organization_id);
            const from = dateQuery(query.from);
            const to = dateQuery(query.to);
            if ((status !== null && !STATUSES.includes(status)) || state === "invalid" || organizationId === "invalid" || from === "invalid" || to === "invalid") {
                return httpExec.validationError(ConstMessagesJson.INVALID_QUERY_PARAMS);
            }
            const list = listQueryOf(reqHandler.getRequest(), JOB_LIST);
            const filters: JobFilters = {
                status, state, organizationId,
                type: textQuery(query.type, 100), queue: textQuery(query.queue, 50), from, to, list,
            };
            const { rows, total } = await this.jobs.list(filters, page, size);
            return httpExec.successAction(await this.answerJobs(rows), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /**
     * GET /me/jobs?state=&page=&size=: the tasks this person started (imports, exports, reports), in words, only the ones
     * of the company they are in now (outside a company, the ones started outside one). Every signed-in person; the jobs
     * of the system and of other people never show here.
     */
    async mine(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            const jwtData: JWTObject | null = reqHandler.getResponse().locals.jwtData ?? null;
            if (!jwtData || jwtData.id === undefined || jwtData.id === null) return httpExec.unauthorizedError(ConstMessagesJson.INVALID_TOKEN);
            const state = stateQuery(reqHandler.getRequest().query.state);
            if (state === "invalid") return httpExec.validationError(ConstMessagesJson.INVALID_QUERY_PARAMS);
            const { page, size } = pageOf(reqHandler.getRequest());
            const organizationId = isMultiTenant() ? currentOrganizationId() : null;
            const { rows, total } = await this.jobs.listStartedBy(String(jwtData.id), organizationId, state, page, size);
            const tasks = await Promise.all(rows.map(row => describeTask(row)));
            return httpExec.successAction(tasks.map(taskToResponse), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /** The jobs of a page with their state in words and the names of who started them and of their companies. */
    private async answerJobs(rows: Job[]): Promise<Record<string, unknown>[]> {
        const [tasks, people] = await Promise.all([Promise.all(rows.map(row => describeTask(row))), this.peopleOf(rows)]);
        return rows.map((row, index) => jobToResponse(row, tasks[index], people));
    }

    /** The names of the people and the companies of [rows] (a table that is not there, in a SaaS without companies, gives none). */
    private async peopleOf(rows: Job[]): Promise<JobPeople> {
        const people: JobPeople = { users: new Map(), organizations: new Map() };
        const userIds = [...new Set(rows.map(row => row.user_id).filter((id): id is string => !!id))];
        const organizationIds = [...new Set(rows.map(row => row.organization_id).filter((id): id is string => !!id))];
        const manager = await this.jobs.getEntityManager();
        if (userIds.length > 0) {
            const users: Array<{ id: string; first_name: string | null; last_name: string | null; email: string | null }> =
                await manager.query("SELECT id, first_name, last_name, email FROM users WHERE id IN (?)", [userIds]).catch(() => []);
            for (const user of users) {
                const name = `${user.first_name ?? ""} ${user.last_name ?? ""}`.trim();
                people.users.set(String(user.id), name !== "" ? name : String(user.email ?? ""));
            }
        }
        if (organizationIds.length > 0) {
            const organizations: Array<{ id: string; name: string }> =
                await manager.query("SELECT id, name FROM organizations WHERE id IN (?)", [organizationIds]).catch(() => []);
            for (const organization of organizations) people.organizations.set(String(organization.id), String(organization.name));
        }
        return people;
    }

    /** GET /jobs/:id */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            if (!(await this.allowed(reqHandler, ConstFunctions.GET_BY_ID))) return;
            const job = await this.findOr404(reqHandler);
            if (job) return httpExec.successAction((await this.answerJobs([job]))[0], ConstHTTPRequest.GET_BY_ID_SUCCESS);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /** POST /jobs/:id/retry: a dead (or failed) job runs again from its first attempt. */
    async retry(reqHandler: RequestHandler): Promise<any> {
        return this.change(reqHandler, (id) => this.jobs.retry(id), JOB_MESSAGES.RETRIED, JOB_MESSAGES.NOT_RETRYABLE);
    }

    /** POST /jobs/:id/cancel: a job that has not run yet is canceled. */
    async cancel(reqHandler: RequestHandler): Promise<any> {
        return this.change(reqHandler, (id) => this.jobs.cancel(id), JOB_MESSAGES.CANCELED, JOB_MESSAGES.NOT_CANCELABLE);
    }

    private async change(reqHandler: RequestHandler, action: (id: number) => Promise<boolean>, okMessage: string, conflictMessage: string) {
        const httpExec = this.httpExec(reqHandler);
        try {
            if (!(await this.allowed(reqHandler, ConstFunctions.UPDATE))) return;
            const job = await this.findOr404(reqHandler);
            if (!job) return;
            if (!(await action(job.id))) {
                // It exists but is in a state where this makes no sense (the message says which states work)
                return httpExec.dynamicError(ConstStatusJson.CONFLICT, conflictMessage);
            }
            const updated = await this.jobs.findJob(job.id);
            return httpExec.successAction(updated ? (await this.answerJobs([updated]))[0] : null, okMessage);
        } catch (error) {
            return httpExec.generalError(error, reqHandler.getMethod(), this.getControllerName());
        }
    }

    /** The job of :id, or null (400 / 404 already answered). */
    private async findOr404(reqHandler: RequestHandler): Promise<Job | null> {
        const httpExec = this.httpExec(reqHandler);
        const id = idParam(reqHandler.getRequest());
        if (id === null) {
            httpExec.paramsError();
            return null;
        }
        const job = await this.jobs.findJob(id);
        if (!job) {
            httpExec.dynamicError(ConstStatusJson.NOT_FOUND, ConstMessagesJson.DONT_EXISTS);
            return null;
        }
        return job;
    }
}

/** Message keys of tenshi/data/json/messages.json. */
export const JOB_MESSAGES = Object.freeze({
    RETRIED: "JOB_RETRIED",
    CANCELED: "JOB_CANCELED",
    NOT_RETRYABLE: "JOB_NOT_RETRYABLE",
    NOT_CANCELABLE: "JOB_NOT_CANCELABLE",
});
