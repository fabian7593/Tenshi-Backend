import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RequestError } from "@TenshiJS/errors/RequestError";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import { ReportQueryError } from "@TenshiJS/reports/ReportQuery";
import { ReportTimeoutError } from "@TenshiJS/reports/ReportRunner";
import { AI_RULES } from "@TenshiJS/builtin/ai/utils/AIErrorRules";
import type HttpAction from "@TenshiJS/helpers/HttpAction";

/** A request of the reports that cannot be served as it is (see RequestError). */
export class ReportError extends RequestError {}

/** Why a chart could not be answered, as the screens tell it apart: what it asks changed or is wrong, no permission, or too slow. */
export type ReportProblem = "invalid" | "no_access" | "too_slow" | "failed";

export function problemOf(error: unknown): ReportProblem {
    if (error instanceof ReportTimeoutError) return "too_slow";
    if (error instanceof ReportQueryError) return error.field === "dataset" ? "no_access" : "invalid";
    return "failed";
}

/**
 * The statuses of the errors of the reports. A query that names something that is not in the catalog of the person is 400,
 * with what there is (a model corrects itself with it); one that took too long is 503 (reason report_too_slow). What the AI
 * answers when it writes a query is the table of the module ai.
 */
export const REPORT_RULES: RuleTable[] = [
    { errorClass: ReportError, codes: {}, otherwise: (error: ReportError, httpExec: HttpAction) => httpExec.dynamicErrorMessageDirectly(error.status, error.message, dataOf(error, error.data)) },
    {
        errorClass: ReportQueryError, codes: {},
        otherwise: (error: ReportQueryError, httpExec: HttpAction) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.VALIDATIONS, error.message,
            dataOf(error, { reason: "report_query" })),
    },
    {
        errorClass: ReportTimeoutError, codes: {},
        otherwise: (error: ReportTimeoutError, httpExec: HttpAction) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.SERVICE_UNAVAILABLE, error.message,
            { reason: "report_too_slow", seconds: error.seconds }),
    },
    ...AI_RULES,
];
