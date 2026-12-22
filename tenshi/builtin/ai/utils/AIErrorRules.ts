import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RagError } from "@TenshiJS/ai/rag/RagService";
import { RagLimitError } from "@TenshiJS/ai/rag/RagLimits";
import { RuleContext, RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import { AICreditsError, AIError, AIErrorCode } from "@TenshiJS/ai/AIErrors";
import { VectorValidationError } from "@TenshiJS/persistance/Vector/VectorSupport";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { maskSecretsForLog } from "@TenshiJS/utils/httpUtils";
import { getStatus } from "@TenshiJS/utils/jsonUtils";
import { AgentRunError, AgentRunErrorCode } from "@TenshiJS/ai/agents/AgentRunService";
import { AIRequestError } from "@TenshiJS/builtin/ai/utils/AIRequestError";
import { REASON_PROVIDER_RATE_LIMITED, creditCapData, insufficientCreditsData } from "@TenshiJS/errors/RefusalReasons";

/*
    The statuses of the errors of the AI routes. Every AIError has a code, so the HTTP status is
    chosen without reading texts:

        limit                                  400  (the client sent too much)
        structured_output                      422  (the model never produced valid JSON)
        rate_limited                           429  (the provider is limiting us; try later)
        unauthorized, bad_request,
        server_error, invalid_response         502  (the provider failed)
        unavailable, timeout, config,
        not_supported, approval_required       503  (AI is not available right now)
        insufficient_credits 402 (not enough AI credits; nothing was sent to the model). 3.1.5: when a monthly
                             cap refused it, data is { reason: "credit_cap", cap, source, limit, used, resets_at }
        model_blocked 503 (3.1.2: the model is blocked to keep the margin until the platform fixes it)
        model_not_in_plan 403 (3.1.4: the plan does not include the model or its level; a better plan does)
        model_not_fit 503 (3.2.5: no model of the level passed the exam of the chat; the platform examines another one)
        guardrail 422 (a guardrail refused it, e.g. a prompt injection; nothing was sent)

    F1, the runs of agents (AgentRunError): not_found 404, invalid and unknown_agent 400, not_paused
    finished and model_not_fit (3.1.23) 409, no_credits 402 (with the credits of the owner), queue_off 503.

    Every AIError answer carries data { reason }, a stable code the screen switches on: the code of
    the error (limit, structured_output, unavailable, timeout, insufficient_credits...), except the
    provider's 429, which is "provider_rate_limited" (not the quota of the person). A run without
    credits (no_credits) answers reason "insufficient_credits" next to the balance.

    The client gets the message of Tenshi (no keys, no prompts); the detail of the provider goes only
    to the server log, masked.
*/

const STATUS_BY_RUN_CODE: Record<AgentRunErrorCode, string> = {
    not_found: ConstStatusJson.NOT_FOUND,
    invalid: ConstStatusJson.VALIDATIONS,
    unknown_agent: ConstStatusJson.VALIDATIONS,
    same_run: ConstStatusJson.CONFLICT,
    not_paused: ConstStatusJson.CONFLICT,
    finished: ConstStatusJson.CONFLICT,
    no_credits: ConstStatusJson.PAYMENT_REQUIRED,
    queue_off: ConstStatusJson.SERVICE_UNAVAILABLE,
    out_of_bounds: ConstStatusJson.UNPROCESSABLE_ENTITY,
    not_failed: ConstStatusJson.CONFLICT,
    model_not_fit: ConstStatusJson.CONFLICT,
};

const STATUS_BY_CODE: Record<AIErrorCode, string> = {
    limit: ConstStatusJson.VALIDATIONS,
    structured_output: ConstStatusJson.UNPROCESSABLE_ENTITY,
    rate_limited: ConstStatusJson.TOO_MANY_REQUESTS,
    unauthorized: ConstStatusJson.BAD_GATEWAY,
    bad_request: ConstStatusJson.BAD_GATEWAY,
    server_error: ConstStatusJson.BAD_GATEWAY,
    invalid_response: ConstStatusJson.BAD_GATEWAY,
    unavailable: ConstStatusJson.AI_UNAVAILABLE,
    timeout: ConstStatusJson.AI_UNAVAILABLE,
    config: ConstStatusJson.AI_UNAVAILABLE,
    not_supported: ConstStatusJson.AI_UNAVAILABLE,
    approval_required: ConstStatusJson.AI_UNAVAILABLE,
    insufficient_credits: ConstStatusJson.PAYMENT_REQUIRED,
    model_blocked: ConstStatusJson.SERVICE_UNAVAILABLE,
    model_not_in_plan: ConstStatusJson.FORBIDDEN,
    model_not_fit: ConstStatusJson.SERVICE_UNAVAILABLE,
    guardrail: ConstStatusJson.UNPROCESSABLE_ENTITY,
};

/** An AIError: its status by code; what the provider said goes only to the server log, masked. */
async function answerAIProviderError(error: AIError, httpExec: HttpAction, context: RuleContext): Promise<any> {
    const status = STATUS_BY_CODE[error.code] ?? ConstStatusJson.BAD_GATEWAY;
    const logText = `AI ${error.code}${error.provider ? ` (${error.provider})` : ""}: ${error.message}` +
                    (error.detail ? ` | ${error.detail}` : "");
    await insertLogBackend(context.method ?? "", context.controller ?? "", maskSecretsForLog(logText), getStatus(status)?.httpStatus ?? 502,
                           ConstStatusJson.ERROR, context.userId ?? null, error.message);
    const data = error instanceof AICreditsError && error.cap !== null ? creditCapData(error.cap)
        : error instanceof AICreditsError && error.agency !== null ? insufficientCreditsData({ paid_by_agency: error.agency })
        : { reason: reasonOfAIError(error.code) };
    return httpExec.dynamicErrorMessageDirectly(status, error.message, data);
}

/**
 * The stable reason of an AIError: its code (no provider detail). The two that mean a refusal of
 * the person's money have the shared names: not enough credits is "insufficient_credits"; the
 * provider limiting us is "provider_rate_limited" (it is not the quota of the person).
 */
export function reasonOfAIError(code: AIErrorCode): string {
    return code === "rate_limited" ? REASON_PROVIDER_RATE_LIMITED : code;
}

/** The 402 of a run that cannot go on without credits: data { reason: "insufficient_credits", ...the balance }. */
function answerRunError(error: AgentRunError, httpExec: HttpAction): any {
    const data = error.code === "no_credits" ? insufficientCreditsData(error.data) : error.data ?? null;
    return httpExec.dynamicErrorMessageDirectly(STATUS_BY_RUN_CODE[error.code], error.message, dataOf(error, data));
}

/**
 * The refusals of the sources of the RAG, in its routes and in the chat with sources and attachments (3.1.9): a missing
 * document 404, one not ready 409, changing the sources of a company without rag.manage 403, sharing from what is not an
 * agency 409, a source past the limits of the plan 402 (reason rag_limit, with the numbers), the rest 503.
 */
export const RAG_ERROR_RULE: RuleTable = {
    errorClass: RagError,
    codes: {
        NOT_FOUND: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.RAG_NOT_FOUND },
        NOT_READY: ConstStatusJson.CONFLICT,
        FORBIDDEN: ConstStatusJson.FORBIDDEN,
        NOT_AGENCY: ConstStatusJson.CONFLICT,
        LIMIT_REACHED: (error, httpExec) => httpExec.dynamicErrorMessageDirectly(ConstStatusJson.PAYMENT_REQUIRED, error.message,
            { reason: "rag_limit", ...(error as RagLimitError).limitData }),
    },
    otherwise: ConstStatusJson.SERVICE_UNAVAILABLE,
};

export const AI_RULES: RuleTable[] = [
    { errorClass: AIRequestError, codes: {}, otherwise: (error: AIRequestError, httpExec) => httpExec.dynamicErrorMessageDirectly(error.status, error.message, dataOf(error, error.data)) },
    {
        errorClass: AgentRunError,
        codes: {},
        otherwise: answerRunError,
    },
    { errorClass: VectorValidationError, codes: {}, otherwise: ConstStatusJson.VALIDATIONS },
    RAG_ERROR_RULE,
    { errorClass: AIError, codes: {}, otherwise: answerAIProviderError },
];