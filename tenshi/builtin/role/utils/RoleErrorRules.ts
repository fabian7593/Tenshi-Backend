import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleAnswer, RuleTable, dataOf, textOf } from "@TenshiJS/errors/answerRuleError";
import { RoleRuleError } from "@TenshiJS/rbac/RoleGuard";

/*
    The statuses of the rules of the roles (tenshi/rbac/RoleGuard.ts), the same for every route:

      forbidden_level, self_change, permission_not_held,
      scope_not_held, system_role, not_assignable,
      company_role                                        403  (the user is known, the rule says no)
      last_super_admin, last_owner, role_in_use,
      code_taken                                          409  (the state of the data does not allow it)
      not_found                                           404
      unknown_role, unknown_permission,
      scope_not_supported, invalid                        400  (the request has to change)

    Every answer carries data { reason: code }: the stable code a screen switches on. The messages of RoleRuleError are
    written for developers (English): they say what to change.
*/
const withReason = (status: string): RuleAnswer => (error, httpExec) =>
    httpExec.dynamicErrorMessageDirectly(status, textOf(error, httpExec), dataOf(error, { reason: (error as RoleRuleError).code }));

export const ROLE_RULES: RuleTable = {
    errorClass: RoleRuleError,
    codes: {
        forbidden_level: withReason(ConstStatusJson.FORBIDDEN),
        self_change: withReason(ConstStatusJson.FORBIDDEN),
        permission_not_held: withReason(ConstStatusJson.FORBIDDEN),
        scope_not_held: withReason(ConstStatusJson.FORBIDDEN),
        system_role: withReason(ConstStatusJson.FORBIDDEN),
        not_assignable: withReason(ConstStatusJson.FORBIDDEN),
        platform_permission: withReason(ConstStatusJson.FORBIDDEN),
        not_editable: withReason(ConstStatusJson.FORBIDDEN),
        company_role: withReason(ConstStatusJson.FORBIDDEN),
        last_super_admin: withReason(ConstStatusJson.CONFLICT),
        last_owner: withReason(ConstStatusJson.CONFLICT),
        role_in_use: withReason(ConstStatusJson.CONFLICT),
        code_taken: withReason(ConstStatusJson.CONFLICT),
        not_found: withReason(ConstStatusJson.NOT_FOUND),
    },
    otherwise: withReason(ConstStatusJson.VALIDATIONS),
};
