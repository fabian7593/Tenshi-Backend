import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { insertLogBackend } from "@TenshiJS/utils/logsUtils";
import { getStatus } from "@TenshiJS/utils/jsonUtils";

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
    | { status: string; key: string; log?: boolean }
    | ((error: any, httpExec: HttpAction, context: RuleContext) => any);

/** The statuses of one error class, by code. */
export interface RuleTable {
    errorClass: abstract new (...args: any[]) => Error;
    codes: Record<string, RuleAnswer>;
    otherwise: RuleAnswer;
}

/** Sends [answer] for [error] (see the forms of RuleAnswer above). */
async function send(answer: RuleAnswer, error: Error, httpExec: HttpAction, context: RuleContext): Promise<any> {
    if (typeof answer === "function") return answer(error, httpExec, context);
    if (typeof answer === "string") return httpExec.dynamicErrorMessageDirectly(answer, error.message);
    if (answer.log) {
        const httpStatus = getStatus(answer.status)?.httpStatus ?? 500;
        await insertLogBackend(context.method ?? "", context.controller ?? "", error.message, httpStatus, ConstStatusJson.ERROR, null, null);
    }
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
