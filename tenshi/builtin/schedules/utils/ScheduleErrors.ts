import { RequestError } from "@TenshiJS/errors/RequestError";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import type HttpAction from "@TenshiJS/helpers/HttpAction";

/** A request of the schedules that cannot be served as it is (see RequestError). */
export class ScheduleError extends RequestError {}

/** Its own errors, and the ones of what it schedules (a task that is not there, a dashboard the person does not see): all are RequestError. */
export const SCHEDULE_RULES: RuleTable[] = [
    { errorClass: RequestError, codes: {}, otherwise: (error: RequestError, httpExec: HttpAction) => httpExec.dynamicErrorMessageDirectly(error.status, error.message, dataOf(error, error.data)) },
];
