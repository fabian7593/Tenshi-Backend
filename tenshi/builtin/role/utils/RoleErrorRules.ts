import { ConstStatusJson } from "@TenshiJS/consts/Const";
import { RuleTable } from "@TenshiJS/errors/answerRuleError";
import { RoleRuleError } from "@TenshiJS/rbac/RoleGuard";

/*
    The statuses of the rules of the roles (tenshi/rbac/RoleGuard.ts), the same for every route:

      forbidden_level, self_change, permission_not_held,
      scope_not_held, system_role, not_assignable         403  (the user is known, the rule says no)
      last_super_admin, last_owner, role_in_use,
      code_taken                                          409  (the state of the data does not allow it)
      not_found                                           404
      unknown_role, unknown_permission,
      scope_not_supported, invalid                        400  (the request has to change)

    The messages of RoleRuleError are written for the client: they say what to change.
*/
export const ROLE_RULES: RuleTable = {
    errorClass: RoleRuleError,
    codes: {
        forbidden_level: ConstStatusJson.FORBIDDEN,
        self_change: ConstStatusJson.FORBIDDEN,
        permission_not_held: ConstStatusJson.FORBIDDEN,
        scope_not_held: ConstStatusJson.FORBIDDEN,
        system_role: ConstStatusJson.FORBIDDEN,
        not_assignable: ConstStatusJson.FORBIDDEN,
        last_super_admin: ConstStatusJson.CONFLICT,
        last_owner: ConstStatusJson.CONFLICT,
        role_in_use: ConstStatusJson.CONFLICT,
        code_taken: ConstStatusJson.CONFLICT,
        not_found: ConstStatusJson.NOT_FOUND,
    },
    otherwise: ConstStatusJson.VALIDATIONS,
};