import { config } from "@TenshiJS/index";
import { FieldErrorCode, FieldErrorParams, fieldError, requiredFields } from "@TenshiJS/errors/FieldErrors";
import { ConstLogs, ConstStatusJson, ConstTemplate } from "@TenshiJS/consts/Const";
import { User } from "@TenshiJS/entity/User";
import { RuleError } from "@TenshiJS/errors/RuleError";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { passwordMaxLength } from "@TenshiJS/helpers/CredentialRules";
import { PasswordPolicy, PasswordRule } from "@TenshiJS/security/PasswordPolicy";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { hashPassword, verifyPassword } from "@TenshiJS/utils/encryptionUtils";
import { resolveLanguage } from "@TenshiJS/i18n/Languages";
import { activeLanguages, pickLanguage, syncLanguagePreference } from "@TenshiJS/i18n/PersonLanguage";
import { insertLogTracking } from "@TenshiJS/utils/logsUtils";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { sendTemplatedEmail } from "@TenshiJS/services/EmailServices/SendTemplatedEmail";
import { NewsState, changeNews, newsStateOf } from "@TenshiJS/services/EmailServices/Newsletter";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserSessionRepository from "@TenshiJS/builtin/auth/repositories/UserSessionRepository";
import { AccountLock } from "@TenshiJS/builtin/auth/services/AccountLock";

/*
    The account of the user itself (routes in MeRoutes.ts): its profile and its password. They work
    on the user of the JWT only (an id of the body or of the URL is never read), so they need no
    permission: that is the difference with /user/edit, which manages the accounts of others.

    A refusal is an AccountRuleError; ACCOUNT_RULES (utils/AccountErrorRules.ts) gives each code its answer.
    Events: user.profile_updated, and user.password_changed (via "change"), which is a security event.
*/

export type AccountRuleCode =
    | "invalid_token"     // the request has no JWT
    | "not_found"         // the account of the JWT does not exist any more
    | "no_fields"         // PUT /me/profile with no field of the profile
    | "required_fields"   // current_password or new_password missing
    | "invalid_field"     // a field of the profile is not valid (data.field says which)
    | "wrong_password"    // the current password is not the one of the account
    | "same_password"     // the new password is the current one
    | "password_policy"   // the new password does not follow the password policy (AUTH.PASSWORD_POLICY)
    | "account_locked"    // too many failed attempts (the same lock as the login)
    | "invalid_email"     // POST /me/email: the new email is not a valid email
    | "same_email"        // POST /me/email: the new email is the one the account has
    | "email_in_use"      // POST /me/email: another account has that email (also when the link is opened)
    | "link_invalid"      // GET /me/email/confirm: the link is not valid, was used or expired
    | "email_undeliverable"; // news_emails true, but the address bounced or marked an email as spam

export class AccountRuleError extends RuleError<AccountRuleCode> {
    /**
     * [field]: the field of an invalid_field. [passwordRules]: the rules a refused password failed.
     * [retryAfterSeconds]: the seconds until a locked account opens by itself (the Retry-After header).
     */
    constructor(code: AccountRuleCode, message: string, public readonly field: string | null = null,
                public readonly passwordRules: PasswordRule[] | null = null, public readonly retryAfterSeconds: number | null = null) {
        super(code, message);
    }
}

/** What a user edits of its own profile: the only columns of the body that are ever read. */
interface ProfileField {
    maxLength: number;
    /** An empty text is saved as null (the field is cleared) */
    nullable: boolean;
    /** A text of regex.json, or a pattern, the value must match */
    check?: (value: string) => string | null;
    /** The canonical form that is saved ("pt_br" -> "pt-BR"), before the check */
    normalize?: (value: string) => string;
}

/** Where the picture of the profile can be: an http(s) URL or a path of this server (never a "javascript:" or "data:" URL). */
const PICTURE_PATTERN = /^(https?:\/\/|\/(?!\/))/i;

const PROFILE_FIELDS: Record<string, ProfileField> = {
    first_name: { maxLength: 250, nullable: false },
    last_name: { maxLength: 250, nullable: false },
    phone_number: { maxLength: 250, nullable: true },
    // An active language (PREFERENCES.LANGUAGES), in any form of its tag: the language of the preferences is the same one
    language: { maxLength: 35, nullable: false, normalize: value => resolveLanguage(value) ?? value,
        check: value => (activeLanguages() as string[]).includes(value) ? null : `The language must be one of ${activeLanguages().join(", ")}` },
    profile_picture_url: { maxLength: 500, nullable: true, check: value => PICTURE_PATTERN.test(value) ? null : "The picture must be an http(s) URL" },
};

/** The fields of the profile, in the order they are answered. */
export const PROFILE_FIELD_NAMES = Object.keys(PROFILE_FIELDS);

/** The profile of [user] as the client sees it: what it can edit and what it can only read. [news]: whether it gets the news (newsStateOf). */
export function profileToResponse(user: User, news: Pick<NewsState, "subscribed">) {
    return {
        id: user.id,
        first_name: user.first_name,
        last_name: user.last_name,
        full_name: `${user.first_name} ${user.last_name}`,
        email: user.email,
        user_name: user.user_name,
        phone_number: user.phone_number,
        language: user.language,
        profile_picture_url: user.profile_picture_url,
        role: user.role_code,
        account_status: user.account_status,
        email_status: user.email_status ?? "ok",
        // Whether the user receives the emails of news (the switch of the profile)
        news_emails: news.subscribed,
        // The address that waits for its link (null when there is none or the link expired)
        pending_email: user.pending_email && user.pending_email_expires_at && new Date(user.pending_email_expires_at).getTime() > Date.now() ? user.pending_email : null,
    };
}

export class AccountService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly sessions: UserSessionRepository = new UserSessionRepository(),
                private readonly accountLock: AccountLock = new AccountLock(users)) {}

    /** The account of the JWT. */
    async accountOf(jwtData: JWTObject | null): Promise<User> {
        if (jwtData == null || jwtData.id === undefined || jwtData.id === null) {
            throw new AccountRuleError("invalid_token", "The request has no valid token");
        }
        const user: User | null = await this.users.findById(jwtData.id, true);
        if (!user) {
            throw new AccountRuleError("not_found", "The account does not exist");
        }
        return user;
    }

    /** GET /me/profile */
    profileOf(jwtData: JWTObject | null): Promise<User> {
        return this.accountOf(jwtData);
    }

    /**
     * PUT /me/profile: checks the fields of [body] that a user can edit (the rest is ignored: the email,
     * the role, the status and everything of the security have their own routes) and saves them.
     */
    async updateProfile(reqHandler: RequestHandler, jwtData: JWTObject | null, body: any): Promise<User> {
        const user = await this.accountOf(jwtData);
        const changes = this.checkedProfile(body);
        const news = this.checkedNewsSwitch(body);
        const fields = [...Object.keys(changes), ...(news === null ? [] : ["news_emails"])];
        if (fields.length === 0) {
            throw new AccountRuleError("no_fields", "Send at least one field of the profile");
        }
        let result: User = user;
        if (Object.keys(changes).length > 0) {
            const updated = await this.users.update(user.id, changes, true);
            if (updated === null) {
                throw new AccountRuleError("not_found", "The account does not exist");
            }
            result = updated;
            // One language per account: a stored preference follows the profile
            if (changes.language !== undefined) await syncLanguagePreference(String(user.id), changes.language);
        }
        if (news !== null && (await this.switchNews(reqHandler, user, news))) {
            result = (await this.users.findById(user.id, true)) ?? result;
        }
        await eventBus.publish("user.profile_updated", { userId: String(user.id), fields, context: eventContextOf(reqHandler.getResponse(), user.id) });
        return result;
    }

    /** The switch "news_emails" of [body]: true or false, null when it is not sent; a value that is not a boolean is an invalid_field. */
    private checkedNewsSwitch(body: any): boolean | null {
        const raw = body?.news_emails;
        if (raw === undefined) return null;
        if (typeof raw !== "boolean") throw new AccountRuleError("invalid_field", "news_emails must be true or false", "news_emails").withFields(fieldError("news_emails", "invalid"));
        return raw;
    }

    /**
     * news_emails: the user receives the emails of category "news". It is their yes or their no: the address and, when the application
     * asks for one, the consent change together (Newsletter.ts). An address that bounced or marked an email as spam is the provider fact: it cannot be turned on from here (email_undeliverable).
     * Returns whether the state changed.
     */
    private async switchNews(reqHandler: RequestHandler, user: User, wanted: boolean): Promise<boolean> {
        if (wanted && (user.email_status === "bounced" || user.email_status === "complained")) {
            throw new AccountRuleError("email_undeliverable", "The address does not receive emails: news cannot be turned on");
        }
        const before = await newsStateOf(user);
        if (before.answered && before.subscribed === wanted) return false;
        await changeNews(user, wanted, "profile", {
            ipAddress: reqHandler.getResponse().locals.ipAddress ?? null, context: eventContextOf(reqHandler.getResponse(), user.id),
        });
        return true;
    }

    /** The values of the profile fields of [body] that are valid, trimmed; throws invalid_field for the first one that is not. */
    private checkedProfile(body: any): Record<string, string | null> {
        const changes: Record<string, string | null> = {};
        for (const name of PROFILE_FIELD_NAMES) {
            const raw = body?.[name];
            if (raw === undefined) continue;
            const rule = PROFILE_FIELDS[name];
            const invalid = (code: FieldErrorCode, message: string, params?: FieldErrorParams) =>
                new AccountRuleError("invalid_field", message, name).withFields(fieldError(name, code, params));

            if (raw === null && rule.nullable) {
                changes[name] = null;
                continue;
            }
            if (typeof raw !== "string") throw invalid(raw === null ? "required" : "invalid", `${name} must be a text`);
            const value = rule.normalize ? rule.normalize(raw.trim()) : raw.trim();
            if (value === "") {
                if (!rule.nullable) throw invalid("required", `${name} cannot be empty`);
                changes[name] = null;
                continue;
            }
            if (value.length > rule.maxLength) throw invalid("too_long", `${name} can have up to ${rule.maxLength} characters`, { max: rule.maxLength });
            const problem = rule.check?.(value) ?? null;
            if (problem !== null) throw invalid("format", problem);
            changes[name] = value;
        }
        return changes;
    }

    /**
     * POST /me/password: the current password proves who is asking (a wrong one counts for the lock of
     * the account like a wrong password of the login). The new one follows the password policy and is
     * not the current one. Every other session of the user ends; the one of this request goes on.
     */
    async changePassword(reqHandler: RequestHandler, jwtData: JWTObject | null, body: any): Promise<void> {
        const user = await this.accountOf(jwtData);
        const current = body?.current_password;
        const next = body?.new_password;
        if (typeof current !== "string" || current === "" || typeof next !== "string" || next === "") {
            throw new AccountRuleError("required_fields", "current_password and new_password are required")
                .withFields(...requiredFields([...(typeof current !== "string" || current === "" ? ["current_password"] : []), ...(typeof next !== "string" || next === "" ? ["new_password"] : [])]));
        }

        await this.proveCurrentPassword(reqHandler, user, current);

        const rules = await PasswordPolicy.check(next, { email: user.email, firstName: user.first_name, lastName: user.last_name });
        if (rules.length > 0) {
            throw new AccountRuleError("password_policy", PasswordPolicy.messageOfAll(rules), null, rules);
        }
        if (next === current) {
            throw new AccountRuleError("same_password", "The new password must be different from the current one");
        }

        const userId = String(user.id);
        const keep = typeof jwtData?.sid === "string" && jwtData.sid !== "" ? jwtData.sid : null;
        const hash = await hashPassword(next);
        const ended = await withTransaction(async (manager) => {
            // The counter starts again, and a link of "forgot password" sent before stops working
            await this.users.withManager(manager).update(user.id, {
                password: hash, has_password: true, fail_login_number: 0, locked_until: null, forgot_password_token: null,
            }, true);
            return this.sessions.withManager(manager).endOthersOf(userId, keep, "password_changed", userId);
        });
        // After the commit: the tokens of the ended sessions stop in every process
        await markSessionsEnded(ended);

        await insertLogTracking(reqHandler, `Password changed`, ConstStatusJson.SUCCESS, null, userId, ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("user.password_changed", { userId, via: "change", context: eventContextOf(reqHandler.getResponse(), user.id) });
        await this.noticeEmail(user);
    }

    /**
     * The current password proves who is asking (POST /me/password, POST /me/email). A wrong one counts for the lock of the
     * account like a wrong password of the login; a locked account is refused first (the same lock as the login).
     */
    async proveCurrentPassword(reqHandler: RequestHandler, user: User, current: string): Promise<void> {
        const lock = await this.accountLock.check(user);
        if (lock.locked) {
            throw new AccountRuleError("account_locked", "The account is locked", null, null, lock.retryAfterSeconds);
        }
        // A password longer than the maximum is a wrong one (the same limit as the login)
        if (Array.from(current).length > passwordMaxLength(config) || !(await verifyPassword(current, user.password))) {
            await this.accountLock.registerFailure(String(user.id));
            await insertLogTracking(reqHandler, `Incorrect current password`, ConstStatusJson.UNAUTHORIZED, null, user.id, ConstLogs.LOGIN_TRACKING);
            throw new AccountRuleError("wrong_password", "The current password is not correct");
        }
    }

    /** Tells the owner of the account that its password changed (a failure is logged by the email service and never breaks the request). */
    private async noticeEmail(user: User): Promise<void> {
        await sendTemplatedEmail(ConstTemplate.PASSWORD_CHANGED_EMAIL, user.email, pickLanguage(user.language), { userName: user.first_name + " " + user.last_name });
    }
}
