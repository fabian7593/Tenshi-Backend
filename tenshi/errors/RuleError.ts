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

import type { FieldError } from "@TenshiJS/errors/FieldErrors";

export class RuleError<Code extends string = string> extends Error {
    /** The stable codes of a validation error, per field (see FieldErrors.ts). The answer carries them in data.errors. */
    public fieldErrors?: FieldError[];

    /**
     * [messageKey] (optional): the key of messages.json that says it for the client (English: the API speaks English
     * only, `info` is for developers; the client reads the stable code `code` / data.reason / data.errors).
     */
    constructor(public readonly code: Code, message: string, public readonly messageKey?: string) {
        super(message);
        // The name of the subclass that was built (RoleRuleError...), so logs say which rule failed.
        this.name = new.target.name;
    }

    /** Adds the stable codes of a validation error (data.errors of the answer); returns the same error so it can be thrown. */
    withFields(...errors: FieldError[]): this {
        this.fieldErrors = [...(this.fieldErrors ?? []), ...errors];
        return this;
    }
}
