/*
    A field that follows a rule of regex.json, as a JSON schema: its pattern, its flags and its lengths.
    The contract shows it, so the clients (Tenshi Web) validate before sending with the same rule the server uses.
*/
import { getRegex } from "tenshi/utils/jsonUtils";
import { JsonSchema } from "tenshi/openapi/RouteRegistry";
import ConfigManager, { AppConfig } from "tenshi/config/ConfigManager";
import { ConstRegex } from "tenshi/consts/Const";

/**
 * A password field as a JSON schema, built from the password policy of [config]: its length and the character kinds
 * it requires, as a pattern (flag "u"). The personal information and the list of passwords cannot be a pattern:
 * GET /auth/password-policy says which of them are on.
 */
export function passwordFieldSchema(base: JsonSchema = { type: "string" }, config: AppConfig = ConfigManager.getInstance().getConfig()): JsonSchema {
    const policy = config.AUTH.PASSWORD_POLICY;
    const lookaheads = [
        policy.REQUIRE_LOWERCASE ? "(?=.*\\p{Ll})" : "",
        policy.REQUIRE_UPPERCASE ? "(?=.*\\p{Lu})" : "",
        policy.REQUIRE_DIGIT ? "(?=.*\\p{Nd})" : "",
        policy.REQUIRE_SYMBOL ? "(?=.*[^\\p{L}\\p{M}\\p{Nd}\\s])" : "",
    ].join("");
    return {
        ...base,
        pattern: `^${lookaheads}.{${policy.MIN_LENGTH},${policy.MAX_LENGTH}}$`,
        "x-pattern-flags": "u",
        minLength: policy.MIN_LENGTH,
        maxLength: policy.MAX_LENGTH,
    };
}

/**
 * [base] with the pattern of the rule [regexKey] (a key of ConstRegex) and its limits. A pattern in JSON
 * schema has no flags, so they go in x-pattern-flags ("u" = Unicode: \p{L} works).
 */
export function regexFieldSchema(regexKey: string, base: JsonSchema = { type: "string" }): JsonSchema {
    // The password follows the policy of the configuration, not a rule of regex.json
    if (regexKey === ConstRegex.PASSWORD_REQUIRED_REGEX) return passwordFieldSchema(base);
    const rule = getRegex(regexKey);
    if (!rule) return base;
    return {
        ...base,
        pattern: rule.regex,
        ...(rule.flags ? { "x-pattern-flags": rule.flags } : {}),
        ...(rule.minLength !== undefined ? { minLength: rule.minLength } : {}),
        ...(rule.maxLength !== undefined ? { maxLength: rule.maxLength } : {}),
    };
}
