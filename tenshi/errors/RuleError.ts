/*
    RuleError: the one base class of every "business rule" error of Tenshi.

    A service that refuses something throws a RuleError with a short `code` ("not_found",
    "last_owner"...) and a message that is safe to show to the client (it says what to change and
    never carries keys, SQL or provider answers). The route layer turns the code into an HTTP status
    with answerRuleError() (see answerRuleError.ts): every module only declares its own table of
    code -> status, it does not write its own answer function.

    Each module extends it with its own codes:

        export type RoleRuleCode = "not_found" | "last_owner";
        export class RoleRuleError extends RuleError<RoleRuleCode> {}
*/

export class RuleError<Code extends string = string> extends Error {
    /**
     * [messageKey] (optional): the key of messages.json that says it for the client. The answer then uses the text
     * of the language of the request (Accept-Language: es has messages.es.json) and [message] is its English text,
     * for the logs.
     */
    constructor(public readonly code: Code, message: string, public readonly messageKey?: string) {
        super(message);
        // The name of the subclass that was built (RoleRuleError...), so logs say which rule failed.
        this.name = new.target.name;
    }
}
