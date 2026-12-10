import { config } from "@TenshiJS/index";
import { requiredFields } from "@TenshiJS/errors/FieldErrors";
import { ConstLogs, ConstStatusJson, ConstTemplate } from "@TenshiJS/consts/Const";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import JWTObject from "@TenshiJS/objects/JWTObject";
import { eventBus } from "@TenshiJS/events/EventBus";
import { eventContextOf } from "@TenshiJS/events/EventContext";
import { emailProblem, normalizeEmail } from "@TenshiJS/helpers/CredentialRules";
import { randomToken, sha256Hex } from "@TenshiJS/security/randomTokens";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { insertLogTracking } from "@TenshiJS/utils/logsUtils";
import { closeSessionsSignedBefore, markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { sendTemplatedEmail } from "@TenshiJS/services/EmailServices/SendTemplatedEmail";
import { pickLanguage } from "@TenshiJS/i18n/PersonLanguage";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import UserSessionRepository from "@TenshiJS/builtin/auth/repositories/UserSessionRepository";
import { AccountRuleError, AccountService } from "@TenshiJS/builtin/user/services/AccountService";

/*
    The change of the email of the account (routes in MeRoutes.ts):

      POST /me/email { new_email, current_password }
            the password proves who asks; the new address must be a valid email, different from the current one and
            not in use. It is kept as pending_email with the SHA-256 hash of a single-use token that expires
            (AUTH.EMAIL_CHANGE_TTL_MINUTES). The NEW address gets the link; the OLD one gets a notice. The email of the
            account does not change yet, and a second request replaces the first one.
      GET  /me/email/confirm/:token   (public: the link of the email)
            the hash of the token finds the account, the address is checked again (another account may have taken it),
            the email changes, every session ends (the link has no session to keep), the old address is told, and the
            security event user.email_changed is written.

    A refusal is an AccountRuleError (ACCOUNT_RULES gives its answer). The emails never carry the password.
*/
export class EmailChangeService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly sessions: UserSessionRepository = new UserSessionRepository(),
                private readonly account: AccountService = new AccountService(users, sessions)) {}

    /** POST /me/email: starts the change. Returns the pending address (the normalized one). */
    async request(reqHandler: RequestHandler, jwtData: JWTObject | null, body: any): Promise<string> {
        const user = await this.account.accountOf(jwtData);
        const newEmail = body?.new_email;
        const current = body?.current_password;
        if (typeof newEmail !== "string" || newEmail.trim() === "" || typeof current !== "string" || current === "") {
            throw new AccountRuleError("required_fields", "new_email and current_password are required")
                .withFields(...requiredFields([...(typeof newEmail !== "string" || newEmail.trim() === "" ? ["new_email"] : []), ...(typeof current !== "string" || current === "" ? ["current_password"] : [])]));
        }
        await this.account.proveCurrentPassword(reqHandler, user, current);

        const email = normalizeEmail(newEmail);
        const problem = emailProblem(email, config);
        if (problem !== null) {
            throw new AccountRuleError("invalid_email", `The new email is not valid: ${problem}`, "new_email");
        }
        // The local part may differ in case only: it is the same address for the person, and the database compares without case
        if (email.toLowerCase() === user.email.toLowerCase()) {
            throw new AccountRuleError("same_email", "The new email is the one the account has");
        }
        if (await this.users.emailInUse(email, String(user.id))) {
            throw new AccountRuleError("email_in_use", "That email already has an account");
        }

        const token = randomToken(32);
        const expiresAt = new Date(Date.now() + config.AUTH.EMAIL_CHANGE_TTL_MINUTES * 60_000);
        await this.users.update(user.id, { pending_email: email, pending_email_token_hash: sha256Hex(token), pending_email_expires_at: expiresAt }, true);

        const language = pickLanguage(user.language);
        const userName = user.first_name + " " + user.last_name;
        await this.send(email, ConstTemplate.EMAIL_CHANGE_CONFIRM_EMAIL, language, {
            userName, token, newEmail: email, minutes: String(config.AUTH.EMAIL_CHANGE_TTL_MINUTES),
        });
        await this.send(user.email, ConstTemplate.EMAIL_CHANGE_REQUESTED_EMAIL, language, { userName, newEmail: email });

        await insertLogTracking(reqHandler, `Email change requested`, ConstStatusJson.SUCCESS, null, String(user.id), ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("user.email_change_requested", { userId: String(user.id), context: eventContextOf(reqHandler.getResponse(), user.id) });
        return email;
    }

    /** GET /me/email/confirm/:token: the link of the email. Returns the new email. */
    async confirm(reqHandler: RequestHandler, rawToken: unknown): Promise<string> {
        const token = typeof rawToken === "string" ? rawToken.trim() : "";
        const user = token === "" ? null : await this.users.getByPendingEmailTokenHash(sha256Hex(token));
        const expiresAt = user?.pending_email_expires_at ? new Date(user.pending_email_expires_at).getTime() : 0;
        if (user === null || !user.pending_email || expiresAt <= Date.now()) {
            throw new AccountRuleError("link_invalid", "The confirmation link is not valid or has expired");
        }
        const newEmail = user.pending_email;
        const oldEmail = user.email;
        // Another account may have taken the address since the request
        if (await this.users.emailInUse(newEmail, String(user.id))) {
            await this.users.update(user.id, { pending_email: null, pending_email_token_hash: null, pending_email_expires_at: null }, true);
            throw new AccountRuleError("email_in_use", "That email already has an account");
        }

        const userId = String(user.id);
        let ended: string[];
        try {
            ended = await withTransaction(async (manager) => {
                // The link works once: the pending values are cleared in the same step. The old reset and activation links stop too.
                await this.users.withManager(manager).update(user.id, {
                    email: newEmail, pending_email: null, pending_email_token_hash: null, pending_email_expires_at: null,
                    forgot_password_token: null, active_register_token: null, is_active_from_email: true, verified_at: new Date(),
                }, true);
                return this.sessions.withManager(manager).endAllOf(userId, "email_changed", userId);
            });
        } catch (error: any) {
            // Two accounts took the same address at the same moment: the unique index of the email decides
            if (error?.code === "ER_DUP_ENTRY" || error?.errno === 1062) {
                throw new AccountRuleError("email_in_use", "That email already has an account");
            }
            throw error;
        }
        // After the commit: the tokens of the ended sessions stop in every process
        await markSessionsEnded(ended);
        await closeSessionsSignedBefore(user.id, Math.floor(Date.now() / 1000));

        const language = pickLanguage(user.language);
        await this.send(oldEmail, ConstTemplate.EMAIL_CHANGED_EMAIL, language, {
            userName: user.first_name + " " + user.last_name, newEmail,
        });
        await insertLogTracking(reqHandler, `Email changed`, ConstStatusJson.SUCCESS, null, userId, ConstLogs.LOGIN_TRACKING);
        await eventBus.publish("user.email_changed", { userId, context: eventContextOf(reqHandler.getResponse(), user.id) });
        return newEmail;
    }

    /** DELETE /me/email: cancels the pending change (the address and its token are cleared). Answers true when there was one; it is the same call when there was none. */
    async cancel(reqHandler: RequestHandler, jwtData: JWTObject | null): Promise<boolean> {
        const user = await this.account.accountOf(jwtData);
        const hadPending = !!user.pending_email;
        if (hadPending || user.pending_email_token_hash) {
            await this.users.update(user.id, { pending_email: null, pending_email_token_hash: null, pending_email_expires_at: null }, true);
            await insertLogTracking(reqHandler, `Email change canceled`, ConstStatusJson.SUCCESS, null, String(user.id), ConstLogs.LOGIN_TRACKING);
        }
        return hadPending;
    }
    /** Sends an email of the catalog (a failure is logged by the email service and never breaks the request). */
    private async send(to: string, template: string, language: string, variables: { [key: string]: string }): Promise<void> {
        await sendTemplatedEmail(template, to, language, variables);
    }
}