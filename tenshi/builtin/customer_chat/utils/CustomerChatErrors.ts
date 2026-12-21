import { RequestError } from "@TenshiJS/errors/RequestError";
import { RuleTable, dataOf } from "@TenshiJS/errors/answerRuleError";
import type HttpAction from "@TenshiJS/helpers/HttpAction";

/** A request of the chat for the customers that cannot be served as it is (see RequestError); data.reason says which. */
export class CustomerChatError extends RequestError {}

/** Its own errors: each answers its status, with data.reason (not_found, origin_not_allowed, not_in_plan, too_many...). */
export const CUSTOMER_CHAT_RULES: RuleTable[] = [
    { errorClass: RequestError, codes: {}, otherwise: (error: RequestError, httpExec: HttpAction) => httpExec.dynamicErrorMessageDirectly(error.status, error.message, dataOf(error, error.data)) },
];
