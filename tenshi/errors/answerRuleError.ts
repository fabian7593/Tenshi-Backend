import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { getMessage, getStatus } from "@TenshiJS/utils/jsonUtils";
import { fieldErrorsData, fieldErrorsOf } from "@TenshiJS/errors/FieldErrors";

/*
    answerRuleError: the one place where a rule error becomes an HTTP answer.

    A module declares a RuleTable per error class: which status each `code` gets and a default for
    the codes it does not list. answerRuleError() finds the table of the error and answers it through
    HttpAction (so the body always has the shape of statusResponse.json). It returns null when no
    table knows the error, so the caller can answer it as a general error (500 with a reference):

        const ROLE_RULES: RuleTable = {
            errorClass: RoleRuleError,
            codes: { not_found: ConstStatusJson.NOT_FOUND },
            otherwise: ConstStatusJson.VALIDATIONS,
        };
        return (await answerRuleError(httpExec, error, ROLE_RULES)) ?? httpExec.generalError(error, method, controller);

    An answer is one of:
      - a status: the message of the error goes to the client (it is written for it);
      - { status, key }: the text of that key of messages.json goes to the client instead;
      - { status, key, log: true }: the same, and the message of the error goes to the server log;
      - { status, key, reason: "some_code" }: the same, and the answer carries data { reason }, a stable
        code the client can switch on (every rule error that a screen must tell apart has one);
      - a function, for the rare answer that needs more (extra data, a masked log...).
*/

/** The extra facts some answers need (a log line needs the method and the controller). */
export interface RuleContext {
    method?: string;
    controller?: string;
    userId?: string | null;
}

export type RuleAnswer =
    | string
    | { status: string; key: string; log?: boolean; reason?: string }
    | ((error: any, httpExec: HttpAction, context: RuleContext) => any);

/** The statuses of one error class, by code. */
export interface RuleTable {
    errorClass: abstract new (...args: any[]) => Error;
    codes: Record<string, RuleAnswer>;
    otherwise: RuleAnswer;
}

/** The English text of [error] for developers: its messages.json key, or its own message. */
export function textOf(error: Error, httpExec: HttpAction): string {
    const key = (error as { messageKey?: string }).messageKey;
    return key !== undefined ? messageIn(httpExec, key) : error.message;
}

/** The text of a messages.json key (English: the API speaks English only). */
function messageIn(httpExec: HttpAction, key: string): string {
    return typeof httpExec.messageOf === "function" ? httpExec.messageOf(key) : getMessage(key);
}

/** The `data` of an answer: the stable codes of the error (data.errors) when it carries them, joined to [data]. */
export function dataOf(error: Error, data: object | null): object | null {
    const errors = fieldErrorsOf(error);
    if (errors.length === 0) return data;
    return { ...(data ?? {}), ...fieldErrorsData(errors) };
}

/** Sends [answer] for [error] (see the forms of RuleAnswer above). */
async function send(answer: RuleAnswer, error: Error, httpExec: HttpAction, context: RuleContext): Promise<any> {
    if (typeof answer === "function") return answer(error, httpExec, context);
    if (typeof answer === "string") {
        const data = dataOf(error, null);
        return data === null ? httpExec.dynamicErrorMessageDirectly(answer, textOf(error, httpExec)) : httpExec.dynamicErrorMessageDirectly(answer, textOf(error, httpExec), data);
    }
    if (answer.log) {
        const httpStatus = getStatus(answer.status)?.httpStatus ?? 500;
        await insertLogBackend(context.method ?? "", context.controller ?? "", error.message, httpStatus, ConstStatusJson.ERROR, null, null);
    }
    // A reason is a stable code for the client (data { reason }): the text can change or be translated, the code does not
    if (answer.reason !== undefined) {
        return httpExec.dynamicErrorMessageDirectly(answer.status, messageIn(httpExec, answer.key), dataOf(error, { reason: answer.reason }));
    }
    const errors = fieldErrorsOf(error);
    if (errors.length > 0) return httpExec.dynamicErrorMessageDirectly(answer.status, messageIn(httpExec, answer.key), dataOf(error, null));
    return httpExec.dynamicError(answer.status, answer.key);
}

/**
 * Answers [error] with the first table that knows its class; null when none does.
 * [tables] are tried in order, so a module can add its own on top of the ones of other modules.
 */
export async function answerRuleError(httpExec: HttpAction, error: unknown, tables: RuleTable | RuleTable[], context: RuleContext = {}): Promise<any | null> {
    const list = Array.isArray(tables) ? tables : [tables];
    for (const table of list) {
        if (error instanceof table.errorClass) {
            const code = (error as { code?: string }).code;
            const answer = (code !== undefined && table.codes[code]) || table.otherwise;
            return send(answer, error, httpExec, context);
        }
    }
    return null;
}

/** answerRuleError(), and a general error (500 with a reference, details only in the log) when no table knows the error. */
export async function answerRuleErrorOrGeneral(httpExec: HttpAction, error: unknown, tables: RuleTable | RuleTable[], context: RuleContext = {}): Promise<any> {
    return (await answerRuleError(httpExec, error, tables, context))
        ?? httpExec.generalError(error, context.method ?? "", context.controller ?? "", context.userId ?? null);
}
