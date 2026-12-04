import { config } from "@TenshiJS/index";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { User } from "@TenshiJS/entity/User";
import { OAuthIdentity } from "@TenshiJS/entity/OAuthIdentity";
import { AccountStatusEnum } from "@TenshiJS/enums/AccountStatusEnum";
import { getPermissionService } from "@TenshiJS/rbac/PermissionService";
import { hashPassword } from "@TenshiJS/utils/encryptionUtils";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { eventBus } from "@TenshiJS/events/EventBus";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { randomToken } from "@TenshiJS/security/randomTokens";
import { AuthTicketRepository } from "@TenshiJS/security/AuthTicketRepository";
import { OAuthProviderFactory } from "@TenshiJS/oauth/OAuthProviderFactory";
import { providerSettings } from "@TenshiJS/oauth/OAuthConfig";
import { OAuthError } from "@TenshiJS/oauth/OAuthErrors";
import { createPkcePair } from "@TenshiJS/oauth/Pkce";
import { OAuthProfile } from "@TenshiJS/oauth/providers/IOAuthProvider";
import { RuleError } from "@TenshiJS/errors/RuleError";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import OAuthIdentityRepository from "@TenshiJS/builtin/auth/repositories/OAuthIdentityRepository";
import { LoginOutcome, SessionService } from "@TenshiJS/builtin/auth/services/SessionService";

/*
    The social login of the auth module (the providers themselves are in tenshi/oauth).

      start()     GET /auth/oauth/:provider/start      a state ticket (with nonce and PKCE verifier)
                                                       and the URL of the provider's login page
      finish()    GET /auth/oauth/:provider/callback   checks the state, exchanges the code, and finds,
                                                       links or creates the user
      exchange()  POST /auth/oauth/exchange            the single-use code of the front end -> the user

    Which user a provider account belongs to:
      1. an identity (provider, subject) that is already linked: its user;
      2. else, a user with the same email, ONLY when the provider says the email is verified: the
         identity is linked to that user (an unverified email could belong to anybody);
      3. else, a new user with OAUTH.DEFAULT_ROLE (OAUTH.ALLOW_SIGNUP), also only with a verified email.

    A provider that cannot be used is an OAuthError (tenshi/oauth); a refusal about the account of the
    request (a code that does not work, a provider that is not linked...) is an OAuthAccountError.
    Both are answered by the tables of utils/OAuthErrorRules.ts.
*/

export type OAuthAccountCode =
    | "required_fields"     // the body has no code
    | "invalid_code"        // the exchange code is unknown, expired, used or of an account that cannot log in
    | "account_not_found"   // the user of the JWT no longer exists
    | "not_linked"          // the provider is not linked to the account
    | "last_login_method";  // the provider is the only way to log in (no password, no other provider)

export class OAuthAccountError extends RuleError<OAuthAccountCode> {}

/** What the state ticket remembers between start() and finish(). */
interface OAuthStatePayload {
    provider: string;
    nonce: string;
    codeVerifier: string | null;
    /** true when a logged-in user is linking a provider (the ticket's user_id is that user) */
    link: boolean;
}

export interface OAuthCallbackResult {
    mode: "login" | "link";
    userId: string;
    provider: string;
}

export class OAuthLoginService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly identities: OAuthIdentityRepository = new OAuthIdentityRepository(),
                private readonly tickets: AuthTicketRepository = new AuthTicketRepository(),
                private readonly sessions: SessionService = new SessionService(users)) {}

    /**
     * Starts a login with [providerName] (or the link of a provider to [linkUserId]): returns the
     * address of the provider's login page.
     */
    async start(providerName: string, linkUserId: string | null = null): Promise<string> {
        const provider = OAuthProviderFactory.forName(providerName);
        const pkce = providerSettings(config.OAUTH, provider.name)?.PKCE === false ? null : createPkcePair();
        const nonce = randomToken(32);
        const payload: OAuthStatePayload = { provider: provider.name, nonce, codeVerifier: pkce?.verifier ?? null, link: linkUserId !== null };
        const state = await this.tickets.issue("oauth_state", Number(config.OAUTH.STATE_TTL_SECONDS) || 600,
                                               { userId: linkUserId, payload: payload as any });
        return provider.authorizationUrl({ state: state.value, nonce, codeChallenge: pkce?.challenge ?? null });
    }

    /** The callback of the provider. Throws OAuthError (its code goes to the front end). */
    async finish(providerName: string, query: Record<string, unknown>, context: EventContext): Promise<OAuthCallbackResult> {
        const lower = String(providerName ?? "").toLowerCase();
        if (typeof query.error === "string" && query.error !== "") {
            throw new OAuthError(query.error === "access_denied" ? "access_denied" : "provider_error",
                                 `The provider answered the callback with error=${query.error.slice(0, 60)}`);
        }
        if (typeof query.code !== "string" || query.code === "" || typeof query.state !== "string" || query.state === "") {
            throw new OAuthError("invalid_state", "The callback has no code or no state");
        }

        // Single use: a second callback with the same state (a replay, a reload) is refused
        const ticket = await this.tickets.consume("oauth_state", query.state);
        const payload = ticket?.payload as OAuthStatePayload | undefined;
        if (!ticket || !payload || payload.provider !== lower) {
            throw new OAuthError("invalid_state", "The state is unknown, expired, already used or of another provider");
        }

        const provider = OAuthProviderFactory.forName(lower);
        const profile = await provider.exchangeCode({ code: query.code, codeVerifier: payload.codeVerifier ?? null, nonce: payload.nonce });

        if (payload.link && ticket.userId) {
            await this.linkToAccount(ticket.userId, profile, context);
            return { mode: "link", userId: ticket.userId, provider: lower };
        }
        const user = await this.userForProfile(profile, context);
        return { mode: "login", userId: String(user.id), provider: lower };
    }

    /** The single-use code the callback gives to the front end (it never carries the tokens). */
    async issueExchangeCode(userId: string, provider: string): Promise<string> {
        const ticket = await this.tickets.issue("oauth_exchange", Number(config.OAUTH.EXCHANGE_CODE_TTL_SECONDS) || 60,
                                                { userId, payload: { provider } });
        return ticket.value;
    }

    /** The user of an exchange code (it works once), or null. */
    async exchange(code: unknown): Promise<{ user: User; provider: string } | null> {
        const ticket = await this.tickets.consume("oauth_exchange", code);
        if (!ticket?.userId) return null;
        const user: User | null = await this.users.findById(ticket.userId, true);
        if (!user || !this.isUsable(user)) return null;
        return { user, provider: String(ticket.payload.provider ?? "") };
    }

    /**
     * POST /auth/oauth/exchange: the login of the user of [code] (it works once). With 2FA on it asks
     * for the code too, the same challenge as a password login (SessionService.continueLogin).
     */
    async login(code: unknown, reqHandler: RequestHandler): Promise<LoginOutcome> {
        if (typeof code !== "string" || code.trim() === "") {
            throw new OAuthAccountError("required_fields", "The body has no exchange code").withFields(fieldError("code", "required"));
        }
        const found = await this.exchange(code);
        if (!found) {
            throw new OAuthAccountError("invalid_code", "The exchange code is not valid");
        }
        return this.sessions.continueLogin(found.user, reqHandler, "oauth", found.provider);
    }

    /** The identities of a user, for GET /auth/oauth/identities. */
    async listIdentities(userId: string): Promise<OAuthIdentity[]> {
        return this.identities.listForUser(userId);
    }

    /**
     * Unlinks [provider] from the user [userId], unless it is the user's only way to log in (no
     * password and no other provider): then nothing changes and it throws OAuthAccountError.
     */
    async unlink(userId: number | string, provider: string, context: EventContext): Promise<void> {
        const user: User | null = await this.users.findById(userId, true);
        if (!user) {
            throw new OAuthAccountError("account_not_found", "The user of the token does not exist");
        }
        const lower = String(provider ?? "").toLowerCase();
        const identities = await this.identities.listForUser(String(user.id));
        const ofProvider = identities.filter(identity => identity.provider === lower);
        if (ofProvider.length === 0) {
            throw new OAuthAccountError("not_linked", "The provider is not linked to the account");
        }
        if (!user.has_password && identities.length === ofProvider.length) {
            throw new OAuthAccountError("last_login_method", "The provider is the only way to log in");
        }
        await this.identities.unlink(String(user.id), lower);
        await eventBus.publish("oauth.unlinked", { userId: String(user.id), provider: lower, context });
    }

    //*************************************** */
    //   Which user the provider account is
    //*************************************** */

    /** Active, not deleted, not suspended or closed. */
    private isUsable(user: User): boolean {
        return !user.is_deleted && user.account_status !== AccountStatusEnum.Suspended && user.account_status !== AccountStatusEnum.Closed;
    }

    private assertUsable(user: User): void {
        if (!this.isUsable(user)) {
            throw new OAuthError("account_disabled", `The account ${user.id} is ${user.is_deleted ? "deleted" : user.account_status}`);
        }
    }

    /** A logged-in user links a provider account (from the link flow). */
    private async linkToAccount(userId: string, profile: OAuthProfile, context: EventContext): Promise<void> {
        const existing = await this.identities.findByProviderSubject(profile.provider, profile.subject);
        if (existing) {
            if (existing.user_id !== userId) {
                throw new OAuthError("identity_in_use", `That ${profile.provider} account is already linked to another user`);
            }
            await this.identities.touch(existing, profile);
            return;
        }
        const user: User | null = await this.users.findById(userId, true);
        if (!user) throw new OAuthError("account_disabled", "The account that started the link does not exist any more");
        this.assertUsable(user);
        await this.identities.link(userId, profile);
        await eventBus.publish("oauth.linked", { userId, provider: profile.provider, context });
    }

    /** The user of [profile] for a login (rules 1, 2 and 3 at the top of this file). */
    private async userForProfile(profile: OAuthProfile, context: EventContext, retried: boolean = false): Promise<User> {
        // 1. Already linked
        const identity = await this.identities.findByProviderSubject(profile.provider, profile.subject);
        if (identity) {
            const user: User | null = await this.users.findById(identity.user_id, true);
            if (!user) throw new OAuthError("account_disabled", "The linked account does not exist any more");
            this.assertUsable(user);
            await this.identities.touch(identity, profile);
            return user;
        }

        if (!profile.email) {
            throw new OAuthError("email_missing", `${profile.provider} gave no verified email for this account`);
        }
        if (!profile.emailVerified) {
            throw new OAuthError("email_not_verified", `${profile.provider} says the email is not verified`);
        }

        try {
            // 2. An account with the same (verified) email
            const existing = await this.users.getUserByEmailParam(profile.email);
            if (existing) {
                this.assertUsable(existing);
                await this.linkExisting(existing, profile);
                await eventBus.publish("oauth.linked", { userId: String(existing.id), provider: profile.provider, context });
                return existing;
            }

            // 3. A new account
            const created = await this.createAccount(profile);
            await eventBus.publish("user.registered", { userId: String(created.id), email: created.email, method: "oauth", provider: profile.provider, context });
            await eventBus.publish("oauth.linked", { userId: String(created.id), provider: profile.provider, context });
            return created;
        } catch (error: any) {
            // Two first logins of the same person at once: the second one finds what the first created
            const duplicate = error?.code === "ER_DUP_ENTRY" || Number(error?.errno) === 1062;
            if (duplicate && !retried) {
                return this.userForProfile(profile, context, true);
            }
            throw error;
        }
    }

    /**
     * Links [profile] to an account with the same verified email. A pending account (never activated
     * with the emailed link) is activated now, and its password is replaced: it was chosen by someone
     * who never proved they own the email, maybe not its real owner ("account pre-hijacking").
     */
    private async linkExisting(user: User, profile: OAuthProfile): Promise<void> {
        const pending = user.account_status === AccountStatusEnum.Pending || !user.is_active_from_email;
        const unknownPassword = pending ? await hashPassword(randomToken(32)) : null;
        await withTransaction(async (manager) => {
            if (pending) {
                await this.users.withManager(manager).update(user.id, {
                    is_active_from_email: true, account_status: AccountStatusEnum.Active, verified_at: new Date(),
                    active_register_token: null, password: unknownPassword, has_password: false,
                }, false);
                user.has_password = false;
                user.account_status = AccountStatusEnum.Active;
                user.is_active_from_email = true;
            }
            await this.identities.withManager(manager).link(String(user.id), profile);
        });
    }

    /**
     * The role of new accounts: OAUTH.DEFAULT_ROLE, or the default role of the database (the client role at first); it must be public.
     */
    private async signupRole(): Promise<string> {
        const permissions = getPermissionService();
        const role = String(config.OAUTH.DEFAULT_ROLE || (await permissions.defaultRole())?.code || "");
        const found = await permissions.roleOf(role);
        if (!found || found.isPublic !== true) {
            throw new OAuthError("role_not_allowed", `OAUTH.DEFAULT_ROLE "${role}" is not a public role (GET /roles)`);
        }
        return role;
    }

    /** A new account for [profile] and its identity, in one transaction. */
    private async createAccount(profile: OAuthProfile): Promise<User> {
        if (config.OAUTH.ALLOW_SIGNUP === false) {
            throw new OAuthError("signup_disabled", "OAUTH.ALLOW_SIGNUP is false and the email has no account");
        }
        const user = new User();
        user.email = profile.email!;
        user.first_name = (profile.firstName || profile.email!.split("@")[0]).slice(0, 250);
        user.last_name = profile.lastName.slice(0, 250);
        // Nobody knows this password: the account logs in with the provider (or sets one with forgot password)
        user.password = await hashPassword(randomToken(32));
        user.has_password = false;
        user.role_code = await this.signupRole();
        user.language = config.SERVER.DEFAULT_LANGUAGE;
        user.is_active_from_email = true;
        user.account_status = AccountStatusEnum.Active;
        user.verified_at = new Date();
        user.fail_login_number = 0;

        return withTransaction(async (manager) => {
            const created = await this.users.withManager(manager).add(user);
            await this.identities.withManager(manager).link(String(created.id), profile);
            return created;
        });
    }
}
