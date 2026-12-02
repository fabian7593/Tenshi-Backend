import { RuleError } from "@TenshiJS/errors/RuleError";

/*
    A login refused because the user already has AUTH.SESSIONS.MAX_PER_USER open sessions and
    AUTH.SESSIONS.ON_LIMIT is "refuse_new". It is its own error class (and its own table,
    SESSION_LIMIT_RULES) because every route that finishes a login can throw it: password,
    social login and the second step of 2FA.
*/
export class SessionLimitError extends RuleError<"too_many_sessions"> {
    constructor() {
        super("too_many_sessions", "The user already has the maximum number of open sessions");
    }
}
