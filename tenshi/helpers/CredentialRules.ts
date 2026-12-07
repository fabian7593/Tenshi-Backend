/*
    The rules of an email (EMAIL_REGEX of regex.json) and of the password of the super administrator (the password
    policy, see tenshi/security/PasswordPolicy.ts) as functions: one place that normalizes an email, checks a value and
    says what is missing.

    It does not use jsonUtils on purpose: "config check" and "setup" run it with the configuration they
    are checking, before the application has started. The messages never hold the value that was checked.
*/
import fs from "fs";
import path from "path";
import { AppConfig, resolveAppFile } from "tenshi/config/ConfigManager";
import { ConstRegex } from "tenshi/consts/Const";
import RegexObject, { toRegExp } from "tenshi/objects/RegexObject";
import { PasswordPolicy, PasswordSubject, customPasswordRule, frameworkMessage } from "tenshi/security/PasswordPolicy";

/** The longest password that login accepts: the MAX_LENGTH of the password policy (login never checks the rest of the policy). */
export function passwordMaxLength(config: AppConfig): number {
    return config.AUTH.PASSWORD_POLICY.MAX_LENGTH;
}

/** The framework file with the default rules (used when the application file does not have one). */
const FRAMEWORK_REGEX_FILE = path.join(__dirname, "..", "data", "json", "regex.json");

function readRules(file: string): Record<string, RegexObject> {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return {};
    }
}

/**
 * The rule [key] of the regex file of [config] (the one of the framework when the file does not have it). With a null [config] (a project that
 * is being created and has no configuration yet) the rule of the framework.
 */
export function credentialRule(key: string, config: AppConfig | null): RegexObject {
    const appRules = config === null ? {} : readRules(resolveAppFile(config.URL_FILES.REGEX_JSON));
    return appRules[key] ?? readRules(FRAMEWORK_REGEX_FILE)[key];
}

/**
 * The email as it is validated and saved: without the spaces around it and with the domain in lower
 * case (the part before the @ keeps its letters: it may be case sensitive).
 */
export function normalizeEmail(email: string): string {
    const trimmed = email.trim();
    const at = trimmed.lastIndexOf("@");
    return at < 0 ? trimmed : trimmed.slice(0, at) + trimmed.slice(at).toLowerCase();
}

/** Normalizes the email of a request body in place (when it has one): the same rule in every route. */
export function normalizeEmailOfBody(body: any): void {
    if (body && typeof body.email === "string") {
        body.email = normalizeEmail(body.email);
    }
}

/** What an email lacks to follow the rule (empty when it follows it). */
export function emailMissing(email: string): string[] {
    const missing: string[] = [];
    const parts = email.split("@");
    if (parts.length !== 2 || parts[0] === "" || parts[1] === "") {
        return ["one @ between the name and the domain"];
    }
    if (email.length > 254) missing.push("at most 254 characters");
    if (parts[0].length > 64) missing.push("at most 64 characters before the @");
    if (parts[0].startsWith(".") || parts[0].endsWith(".") || email.includes("..")) {
        missing.push("no dot at the start or the end of the name, and no two dots in a row");
    }
    if (missing.length === 0) missing.push("a name with letters, numbers or ._%+-= and similar, and a domain like example.com");
    return missing;
}

/**
 * Why [password] does not follow the password policy of [config] (the rules AUTH.PASSWORD_POLICY can check without
 * waiting: not the blocklist a project registered), or null when it does. Never repeats the password.
 * [subject] is the email and the name the password may not contain.
 */
export function passwordProblem(password: unknown, config: AppConfig, subject: PasswordSubject = {}): string | null {
    if (typeof password !== "string") return "it is not a text";
    const custom = customPasswordRule(credentialRule(ConstRegex.PASSWORD_REQUIRED_REGEX, config));
    const failed = PasswordPolicy.localRules(password, subject, config, custom);
    if (failed.length === 0) return null;
    return failed.map(rule => PasswordPolicy.messageOf(rule, config, custom, frameworkMessage)).join(", ");
}

/** Why [email] does not follow EMAIL_REGEX of [config] (null: the one of the framework), or null when it does. Never repeats the email. */
export function emailProblem(email: unknown, config: AppConfig | null): string | null {
    if (typeof email !== "string") return "it is not a text";
    const rule = credentialRule(ConstRegex.EMAIL_REGEX, config);
    if (toRegExp(rule).test(normalizeEmail(email))) return null;
    return `it needs ${emailMissing(normalizeEmail(email)).join(", ")}`;
}

/**
 * The problems of the super administrator of [config] (SUPER_ADMIN.USER_EMAIL and SUPER_ADMIN.PASSWORD):
 * the account is created with them, so it must be able to log in. An empty value is not reported here
 * (the setup skips the account and the production guard reports the empty secret). Names only, never values.
 */
export function superAdminProblems(config: AppConfig): string[] {
    const problems: string[] = [];
    const admin = config.SUPER_ADMIN;
    if (typeof admin?.USER_EMAIL === "string" && admin.USER_EMAIL.trim() !== "") {
        const reason = emailProblem(admin.USER_EMAIL, config);
        if (reason) problems.push(`SUPER_ADMIN.USER_EMAIL is not a valid email: ${reason}`);
    }
    if (typeof admin?.PASSWORD === "string" && admin.PASSWORD !== "") {
        const reason = passwordProblem(admin.PASSWORD, config, { email: admin.USER_EMAIL, firstName: admin.FIRST_NAME, lastName: admin.LAST_NAME });
        if (reason) problems.push(`SUPER_ADMIN.PASSWORD does not follow the password policy (AUTH.PASSWORD_POLICY): ${reason}`);
    }
    return problems;
}
