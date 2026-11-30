import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstHTTPRequest, ConstMessagesJson } from "@TenshiJS/consts/Const";
import { LoginOutcome } from "@TenshiJS/builtin/auth/services/SessionService";

/**
 * The answer of a login (password, social login exchange, 2FA verify): 200 with the tokens, or 200
 * with the challenge of the second step and a message that says what to call next.
 */
export function answerLogin(httpExec: HttpAction, outcome: LoginOutcome) {
    if (outcome.step === "done") {
        return httpExec.successAction(outcome.data, ConstHTTPRequest.LOGIN_SUCCESS);
    }
    if (outcome.step === "two_factor") {
        return httpExec.successAction(outcome.data, ConstMessagesJson.TWO_FACTOR_REQUIRED);
    }
    return httpExec.successAction(outcome.data, ConstMessagesJson.TWO_FACTOR_SETUP_REQUIRED);
}
