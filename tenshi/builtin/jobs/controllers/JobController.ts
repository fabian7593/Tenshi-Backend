import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstFunctions, ConstHTTPRequest, ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { Job } from "@TenshiJS/entity/Job";
import { JobRepository, JobFilters } from "@TenshiJS/queue/JobRepository";
import { dateQuery, idParam, listQueryOf, paginationOf, textQuery } from "@TenshiJS/helpers/RequestParams";
import { JOB_LIST } from "@TenshiJS/generics/CoreListSpecs";
import { jobToResponse } from "@TenshiJS/builtin/jobs/dtos/JobDTO";

/** The states the listing can filter by. */
const STATUSES = ["pending", "running", "succeeded", "failed", "dead", "canceled"];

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
            const from = dateQuery(query.from);
            const to = dateQuery(query.to);
            if ((status !== null && !STATUSES.includes(status)) || from === "invalid" || to === "invalid") {
                return httpExec.validationError(ConstMessagesJson.INVALID_QUERY_PARAMS);
            }
            const list = listQueryOf(reqHandler.getRequest(), JOB_LIST);
            const filters: JobFilters = { status, type: textQuery(query.type, 100), queue: textQuery(query.queue, 50), from, to, list };
            const { rows, total } = await this.jobs.list(filters, page, size);
            return httpExec.successAction(rows.map(jobToResponse), ConstHTTPRequest.GET_ALL_SUCCESS, paginationOf(total, page, size));
        });
    }

    /** GET /jobs/:id */
    async getOne(reqHandler: RequestHandler): Promise<any> {
        const httpExec = this.httpExec(reqHandler);
        try {
            if (!(await this.allowed(reqHandler, ConstFunctions.GET_BY_ID))) return;
            const job = await this.findOr404(reqHandler);
            if (job) return httpExec.successAction(jobToResponse(job), ConstHTTPRequest.GET_BY_ID_SUCCESS);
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
            return httpExec.successAction(updated ? jobToResponse(updated) : null, okMessage);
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
