/*
    The password policy (AUTH.PASSWORD_POLICY): which rules a new password follows, and which ones it failed.

    It is a list of named rules instead of one regex so a client can say WHICH rule failed (the sign-up form
    ticks a list as the user types), and so it can look at things a regex cannot: a list of forbidden
    passwords and the email and the name of the person. Where it applies: register, reset password, and
    create or edit a user that comes with a password. Login does not apply it (an old account must still
    log in), and the super administrator is checked by setup, "config check" and the production guard.

    Compatibility: a project of 1.x or 2.0 that changed PASSWORD_REQUIRED_REGEX in its regex.json keeps that
    regex as one more rule (custom_rule); "config check" tells it to move to AUTH.PASSWORD_POLICY.
*/
import fs from "fs";
import path from "path";
import { AppConfig } from "tenshi/config/ConfigManager";
import ConfigManager from "tenshi/config/ConfigManager";
import RegexObject, { toRegExp } from "tenshi/objects/RegexObject";
import { ConstRegex, ConstStatusJson } from "tenshi/consts/Const";
import type HttpAction from "tenshi/helpers/HttpAction";
import { isInBlocklistFile, passwordBlocklistProvider, blocksCommonPasswords } from "tenshi/security/PasswordBlocklist";

/** The rules, in the order the errors list them. */
export const PASSWORD_RULES = [
    "too_short", "too_long", "missing_lowercase", "missing_uppercase", "missing_digit", "missing_symbol",
    "contains_personal_info", "common_password", "custom_rule",
] as const;
export type PasswordRule = typeof PASSWORD_RULES[number];

/** What the password must not contain: the email and the name of the person it belongs to (all optional). */
export interface PasswordSubject {
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
}

/** The policy as the endpoint GET /auth/password-policy shows it (never the list of passwords). */
export interface PasswordPolicyView {
    min_length: number;
    max_length: number;
    require_lowercase: boolean;
    require_uppercase: boolean;
    require_digit: boolean;
    require_symbol: boolean;
    blocks_personal_info: boolean;
    blocks_common_passwords: boolean;
}

/** Shortest part of an email or of a name that a password may not contain. */
export const PERSONAL_PART_MIN_LENGTH = 4;

/** The key of messages.json of each rule ("{min}" and "{max}" are replaced by the limits). */
export const PASSWORD_RULE_MESSAGES: Readonly<Record<PasswordRule, string>> = Object.freeze({
    too_short: "PASSWORD_RULE_TOO_SHORT",
    too_long: "PASSWORD_RULE_TOO_LONG",
    missing_lowercase: "PASSWORD_RULE_MISSING_LOWERCASE",
    missing_uppercase: "PASSWORD_RULE_MISSING_UPPERCASE",
    missing_digit: "PASSWORD_RULE_MISSING_DIGIT",
    missing_symbol: "PASSWORD_RULE_MISSING_SYMBOL",
    contains_personal_info: "PASSWORD_RULE_CONTAINS_PERSONAL_INFO",
    common_password: "PASSWORD_RULE_COMMON_PASSWORD",
    custom_rule: "PASSWORD_RULE_CUSTOM_RULE",
});

/** The PASSWORD_REQUIRED_REGEX of Tenshi 1.x and 2.0: a project that still has it has not changed it (so it is not a custom rule). */
export const FRAMEWORK_OLD_PASSWORD_REGEXES: ReadonlyArray<string> = Object.freeze([
    "^(?=.*\\d)(?=.*[!@#$%^&*/])(?=.*[a-z])(?=.*[A-Z]).{8,}$",
]);

/**
 * The PASSWORD_REQUIRED_REGEX of the regex.json of the project when it changed it (a project of 1.x or 2.0),
 * or null when there is none or it is the one of Tenshi 2.0. Applied as the rule custom_rule.
 */
export function customPasswordRule(rule: RegexObject | undefined | null): RegexObject | null {
    if (!rule || typeof rule.regex !== "string" || rule.regex === "") return null;
    return FRAMEWORK_OLD_PASSWORD_REGEXES.includes(rule.regex) ? null : rule;
}

/** The parts of the subject that a password may not contain, in lower case. */
function personalParts(subject: PasswordSubject): string[] {
    const parts: string[] = [];
    const add = (text: string) => {
        const part = text.normalize("NFC").toLowerCase();
        if (Array.from(part).length >= PERSONAL_PART_MIN_LENGTH) parts.push(part);
    };
    if (typeof subject.email === "string" && subject.email.includes("@")) add(subject.email.slice(0, subject.email.lastIndexOf("@")).trim());
    for (const name of [subject.firstName, subject.lastName]) {
        if (typeof name === "string") name.split(/[^\p{L}\p{M}\p{Nd}]+/u).forEach(add);
    }
    return parts;
}

/*
    jsonUtils and the logger read the configuration of the running application when they load. "config check" and
    "setup" use this file with the configuration they are checking, so they are loaded only when a request needs them.
*/
function runtimeRule(): RegexObject | undefined {
    return require("tenshi/utils/jsonUtils").getRegex(ConstRegex.PASSWORD_REQUIRED_REGEX);
}
/** The text of a key of messages.json of the running application (it may be translated or rewritten by the project). */
function messageText(key: string): string {
    return require("tenshi/utils/jsonUtils").getMessage(key);
}

/** The text of a key of the messages.json of the framework (for the tools that run without the application). */
export function frameworkMessage(key: string): string {
    try {
        const messages = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "json", "messages.json"), "utf8"));
        return messages[key] ?? key;
    } catch {
        return key;
    }
}
function logError(message: string): void {
    require("tenshi/utils/logger").default("ERROR", message);
}

export class PasswordPolicy {
    /** The policy of the configuration in use. */
    private static currentConfig(): AppConfig {
        return ConfigManager.getInstance().getConfig();
    }

    /**
     * The rules [password] fails that need no waiting: length, letters, digit, symbol, the name of the person, the
     * file of passwords and the rule of the project ([customRule]). Setup and "config check" use this one.
     */
    static localRules(password: string, subject: PasswordSubject, config: AppConfig, customRule: RegexObject | null = null): PasswordRule[] {
        const policy = config.AUTH.PASSWORD_POLICY;
        const failed: PasswordRule[] = [];
        const length = Array.from(password).length;
        if (length < policy.MIN_LENGTH) failed.push("too_short");
        if (length > policy.MAX_LENGTH) failed.push("too_long");
        if (policy.REQUIRE_LOWERCASE && !/\p{Ll}/u.test(password)) failed.push("missing_lowercase");
        if (policy.REQUIRE_UPPERCASE && !/\p{Lu}/u.test(password)) failed.push("missing_uppercase");
        if (policy.REQUIRE_DIGIT && !/\p{Nd}/u.test(password)) failed.push("missing_digit");
        // A symbol is not a letter, a mark (an accent apart from its letter), a digit or a space
        if (policy.REQUIRE_SYMBOL && !/[^\p{L}\p{M}\p{Nd}\s]/u.test(password)) failed.push("missing_symbol");
        if (policy.BLOCK_PERSONAL_INFO) {
            const lower = password.normalize("NFC").toLowerCase();
            if (personalParts(subject).some(part => lower.includes(part))) failed.push("contains_personal_info");
        }
        if (isInBlocklistFile(password, config)) failed.push("common_password");
        if (customRule !== null && !toRegExp(customRule).test(password)) failed.push("custom_rule");
        return failed;
    }

    /**
     * The rules [password] fails, in the order of PASSWORD_RULES (empty when it follows them all). It adds the
     * blocklist the project registered (registerPasswordBlocklist), which may take time (a service).
     * A blocklist that throws is logged and ignored: a service that is down must not stop every sign-up.
     */
    static async check(password: unknown, subject: PasswordSubject = {}, config: AppConfig = PasswordPolicy.currentConfig()): Promise<PasswordRule[]> {
        const text = typeof password === "string" ? password : String(password ?? "");
        const failed = PasswordPolicy.localRules(text, subject, config, customPasswordRule(runtimeRule()));
        const provider = passwordBlocklistProvider();
        if (provider !== null && !failed.includes("common_password")) {
            try {
                if (await provider.isBlocked(text)) failed.push("common_password");
            } catch (error: any) {
                logError(`The password blocklist of the project failed and was ignored: ${error?.message ?? error}`);
            }
        }
        return PASSWORD_RULES.filter(rule => failed.includes(rule));
    }

    /** The policy for a client (GET /auth/password-policy). */
    static describe(config: AppConfig = PasswordPolicy.currentConfig()): PasswordPolicyView {
        const policy = config.AUTH.PASSWORD_POLICY;
        return {
            min_length: policy.MIN_LENGTH,
            max_length: policy.MAX_LENGTH,
            require_lowercase: policy.REQUIRE_LOWERCASE,
            require_uppercase: policy.REQUIRE_UPPERCASE,
            require_digit: policy.REQUIRE_DIGIT,
            require_symbol: policy.REQUIRE_SYMBOL,
            blocks_personal_info: policy.BLOCK_PERSONAL_INFO,
            blocks_common_passwords: blocksCommonPasswords(config),
        };
    }

    /** The text of one rule (the message of messages.json with the limits in it; the message of the rule of the project for custom_rule). */
    static messageOf(rule: PasswordRule, config: AppConfig = PasswordPolicy.currentConfig(), customRule: RegexObject | null = null,
                      text: (key: string) => string = messageText): string {
        if (rule === "custom_rule" && customRule?.message) return customRule.message;
        return text(PASSWORD_RULE_MESSAGES[rule])
            .replace("{min}", String(config.AUTH.PASSWORD_POLICY.MIN_LENGTH))
            .replace("{max}", String(config.AUTH.PASSWORD_POLICY.MAX_LENGTH));
    }

    /** The text of the failed rules together (the message of the 400 answer). */
    static messageOfAll(rules: ReadonlyArray<PasswordRule>, config: AppConfig = PasswordPolicy.currentConfig()): string {
        const customRule = customPasswordRule(runtimeRule());
        return rules.map(rule => PasswordPolicy.messageOf(rule, config, customRule)).join(". ");
    }
}

/**
 * The 400 answer of a password that fails the policy: the usual envelope with the text of the rules and
 * data { field: "password", rules: [codes] } so a form can mark each rule.
 */
export function answerPasswordPolicy(httpAction: HttpAction, rules: ReadonlyArray<PasswordRule>) {
    return httpAction.dynamicErrorMessageDirectly(ConstStatusJson.REGEX, PasswordPolicy.messageOfAll(rules), { field: "password", rules: [...rules] });
}

/** The subject of a request body (register, create or edit a user). */
export function subjectOfBody(body: any): PasswordSubject {
    return { email: body?.email, firstName: body?.first_name, lastName: body?.last_name };
}
