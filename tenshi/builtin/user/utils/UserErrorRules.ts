import { ConstMessagesJson, ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { UserRuleError } from "@TenshiJS/builtin/user/services/UserService";

/*
    The statuses of the errors of the account routes (UserService). The client gets a text of
    messages.json. The rules of the levels of the roles are RoleRuleErrors (ROLE_RULES of the role
    module), answered after this table.

      invalid_token    401
      unknown_role     400
      role_forbidden   403
      anything else    404 (not_found)
*/
export const USER_RULES: RuleTable = {
    errorClass: UserRuleError,
    codes: {
        invalid_token: { status: ConstStatusJson.UNAUTHORIZED, key: ConstMessagesJson.INVALID_TOKEN },
        unknown_role: { status: ConstStatusJson.VALIDATIONS, key: ConstMessagesJson.UNKNOWN_ROLE },
        role_forbidden: { status: ConstStatusJson.FORBIDDEN, key: ConstMessagesJson.ROLE_RULE_FORBIDDEN },
    },
    otherwise: { status: ConstStatusJson.NOT_FOUND, key: ConstMessagesJson.DONT_EXISTS },
};
