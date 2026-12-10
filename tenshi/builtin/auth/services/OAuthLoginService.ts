import { timingSafeEqual } from "crypto";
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
import { ConstTemplate } from "@TenshiJS/consts/Const";
import { randomToken, sha256Hex } from "@TenshiJS/security/randomTokens";
import { AuthTicketRepository } from "@TenshiJS/security/AuthTicketRepository";
import { OAuthProviderFactory } from "@TenshiJS/oauth/OAuthProviderFactory";
import { providerSettings } from "@TenshiJS/oauth/OAuthConfig";
import { getOAuthProviderDefinition } from "@TenshiJS/oauth/OAuthProviderRegistry";
import { OAuthError } from "@TenshiJS/oauth/OAuthErrors";
import { createPkcePair } from "@TenshiJS/oauth/Pkce";
import { OAuthProfile } from "@TenshiJS/oauth/providers/IOAuthProvider";
import { RuleError } from "@TenshiJS/errors/RuleError";
import RequestHandler from "@TenshiJS/generics/RequestHandler/RequestHandler";
import UserRepository from "@TenshiJS/builtin/user/repositories/UserRepository";
import OAuthIdentityRepository from "@TenshiJS/builtin/auth/repositories/OAuthIdentityRepository";
import { LoginOutcome, SessionService } from "@TenshiJS/builtin/auth/services/SessionService";
import { sendAccountEmail } from "@TenshiJS/builtin/auth/services/SecurityEmails";
import { Language } from "@TenshiJS/i18n/Languages";
import { defaultLanguage } from "@TenshiJS/i18n/PersonLanguage";

/*
    The social login of the auth module (the providers themselves are in tenshi/oauth).

      start()        GET /auth/oauth/:provider/start      a state ticket (with nonce and PKCE verifier)
                                                          and the URL of the provider's login page
      finish()       GET /auth/oauth/:provider/callback   checks the state, exchanges the code, and finds,
                                                          links or creates the user (login), or asks for the
                                                          confirmation of the link (link)
      exchange()     POST /auth/oauth/exchange            the single-use code of the front end -> the user
      confirmLink()  POST /auth/oauth/link/confirm        the single-use link code + the session that asked -> linked

    Which user a provider account belongs to:
      1. an identity (provider, subject) that is already linked: its user;
      2. else, a user with the same email, ONLY when the provider says the email is verified: the
         identity is linked to that user (an unverified email could belong to anybody);
      3. else, a new user with OAUTH.DEFAULT_ROLE (OAUTH.ALLOW_SIGNUP), also only with a verified email.
    A user has one identity per provider. Linking to an account that already existed tells its owner by email.

    Linking a provider is tied to the session that asked for it: the callback of a link does NOT link. It gives
    the browser a single-use code, and the account is linked only when the session of the user who started the
    link confirms that code. A link that somebody else opens (a link sent to a victim) ends in a refusal.

    A login is always tied to the client that started it: start() needs a "client_state" the client made and
    keeps (only its SHA-256 is stored); the exchange code carries that hash and exchange() needs the same
    "client_state" again. The link of a provider needs none: it is already tied to the session that asked for it.

    A provider that cannot be used is an OAuthError (tenshi/oauth); a refusal about the account of the
    request (a code that does not work, a provider that is not linked...) is an OAuthAccountError.
    Both are answered by the tables of utils/OAuthErrorRules.ts.
*/

export type OAuthAccountCode =
    | "required_fields"       // the body has no code
    | "invalid_code"          // the exchange or link code is unknown, expired, used, of an account that cannot log in, or the client_state is missing or does not match
    | "account_not_found"     // the user of the JWT no longer exists
    | "not_linked"            // the provider is not linked to the account
    | "last_login_method"     // the provider is the only way to log in (no password, no other provider)
    | "link_session_mismatch"; // the link was started by another session

export class OAuthAccountError extends RuleError<OAuthAccountCode> {}

/** The client "state" that ties a login to its browser: made by the client, 16 to 128 URL-safe characters. */
const CLIENT_STATE = /^[A-Za-z0-9._~-]{16,128}$/;

/** What the state ticket remembers between start() and finish(). */
interface OAuthStatePayload {
    provider: string;
    nonce: string;
    codeVerifier: string | null;
    /** true when a logged-in user is linking a provider (the ticket's user_id is that user) */
    link: boolean;
    /** SHA-256 of the client "state" of a login; null in a link (a link is tied to the session instead) */
    stateHash: string | null;
}

/** What a link code remembers: the person at the provider, until the session that asked confirms it. */
interface OAuthLinkPayload {
    provider: string;
    profile: OAuthProfile;
}

export interface OAuthCallbackResult {
    mode: "login" | "link";
    /** login: the user who logs in. link: the user whose session started the link */
    userId: string;
    provider: string;
    /** login: the hash of the client state to put in the exchange code (null in a link) */
    stateHash: string | null;
    /** link: the single-use code the front end gives back to confirm the link */
    linkCode: string | null;
}

export interface OAuthStartOptions {
    /** The user who links a provider (the link flow) */
    linkUserId?: string | null;
    /** The client "state" that ties a login to the client that made it (required, except in the link of a provider) */
    clientState?: unknown;
}

function sameHash(a: string, b: string): boolean {
    const left = Buffer.from(a, "utf8");
    const right = Buffer.from(b, "utf8");
    return left.length === right.length && timingSafeEqual(left, right);
}

function isDuplicate(error: any): boolean {
    return error?.code === "ER_DUP_ENTRY" || Number(error?.errno) === 1062;
}

/** How a provider is written in an email: its label, or its name with a capital. */
function providerLabel(provider: string): string {
    const label = getOAuthProviderDefinition(provider)?.label;
    return label && label.trim() !== "" ? label : provider.charAt(0).toUpperCase() + provider.slice(1);
}

export class OAuthLoginService {

    constructor(private readonly users: UserRepository = new UserRepository(),
                private readonly identities: OAuthIdentityRepository = new OAuthIdentityRepository(),
                private readonly tickets: AuthTicketRepository = new AuthTicketRepository(),
                private readonly sessions: SessionService = new SessionService(users)) {}

    /**
     * Starts a login with [providerName] (or the link of a provider to options.linkUserId): returns the
     * address of the provider's login page. A login needs options.clientState (see above); a link needs none.
     */
    async start(providerName: string, options: OAuthStartOptions = {}): Promise<string> {
        const linkUserId = options.linkUserId ?? null;
        const provider = OAuthProviderFactory.forName(providerName);
        const stateHash = linkUserId === null ? this.hashOfClientState(options.clientState) : null;
        const pkce = providerSettings(config.OAUTH, provider.name)?.PKCE === false ? null : createPkcePair();
        const nonce = randomToken(32);
        const payload: OAuthStatePayload = {
            provider: provider.name, nonce, codeVerifier: pkce?.verifier ?? null, link: linkUserId !== null,
            stateHash,
        };
        const state = await this.tickets.issue("oauth_state", Number(config.OAUTH.STATE_TTL_SECONDS) || 600,
                                               { userId: linkUserId, payload: payload as any });
        return provider.authorizationUrl({ state: state.value, nonce, codeChallenge: pkce?.challenge ?? null });
    }

    /** The SHA-256 of a login's client_state; throws invalid_client_state when it is missing or not 16 to 128 URL-safe characters. */
    private hashOfClientState(clientState: unknown): string {
        if (typeof clientState !== "string" || !CLIENT_STATE.test(clientState)) {
            throw new OAuthError("invalid_client_state", "The client_state is required and must have 16 to 128 characters of A-Z, a-z, 0-9, \".\", \"_\", \"~\" and \"-\"");
        }
        return sha256Hex(clientState);
    }

    /** The callback of the provider. [language] is the one of the browser, for a new account. Throws OAuthError (its code goes to the front end). */
    async finish(providerName: string, query: Record<string, unknown>, context: EventContext, language: Language = defaultLanguage()): Promise<OAuthCallbackResult> {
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
            // The callback never links: whoever opened this address may not be the user who asked for the link
            const linkCode = await this.issueLinkCode(ticket.userId, profile);
            return { mode: "link", userId: ticket.userId, provider: lower, stateHash: null, linkCode };
        }
        const user = await this.userForProfile(profile, context, language);
        return { mode: "login", userId: String(user.id), provider: lower, stateHash: payload.stateHash, linkCode: null };
    }

    /** The single-use code the callback gives to the front end (it never carries the tokens). */
    async issueExchangeCode(userId: string, provider: string, stateHash: string | null): Promise<string> {
        const ticket = await this.tickets.issue("oauth_exchange", Number(config.OAUTH.EXCHANGE_CODE_TTL_SECONDS) || 60,
                                                { userId, payload: { provider, stateHash } });
        return ticket.value;
    }

    /** The code that confirms a link: it keeps who is being linked, and works once, for the user who asked. */
    private async issueLinkCode(userId: string, profile: OAuthProfile): Promise<string> {
        const payload: OAuthLinkPayload = { provider: profile.provider, profile };
        const ticket = await this.tickets.issue("oauth_link", Number(config.OAUTH.EXCHANGE_CODE_TTL_SECONDS) || 60,
                                                { userId, payload: payload as any });
        return ticket.value;
    }

    /**
     * The user of an exchange code (it works once), or null. [state] must be the client_state the client gave to
     * start(); with another one (or none) the code is burnt and answers null.
     */
    async exchange(code: unknown, state: unknown): Promise<{ user: User; provider: string } | null> {
        const ticket = await this.tickets.consume("oauth_exchange", code);
        if (!ticket?.userId) return null;
        const stateHash = ticket.payload.stateHash;
        if (typeof stateHash !== "string" || typeof state !== "string" || !sameHash(sha256Hex(state), stateHash)) {
            return null;
        }
        const user: User | null = await this.users.findById(ticket.userId, true);
        if (!user || !this.isUsable(user)) return null;
        return { user, provider: String(ticket.payload.provider ?? "") };
    }

    /**
     * POST /auth/oauth/exchange: the login of the user of [code] (it works once). With 2FA on it asks
     * for the code too, the same challenge as a password login (SessionService.continueLogin).
     */
    async login(code: unknown, reqHandler: RequestHandler, state: unknown): Promise<LoginOutcome> {
        if (typeof code !== "string" || code.trim() === "") {
            throw new OAuthAccountError("required_fields", "The body has no exchange code").withFields(fieldError("code", "required"));
        }
        const found = await this.exchange(code, state);
        if (!found) {
            throw new OAuthAccountError("invalid_code", "The exchange code is not valid");
        }
        return this.sessions.continueLogin(found.user, reqHandler, "oauth", found.provider);
    }

    /**
     * POST /auth/oauth/link/confirm: links the provider account of [code] to [sessionUserId], only when that
     * user is the one who started the link. The code works once: a refusal burns it. Returns the provider.
     */
    async confirmLink(sessionUserId: string, code: unknown, context: EventContext): Promise<string> {
        if (typeof code !== "string" || code.trim() === "") {
            throw new OAuthAccountError("required_fields", "The body has no link code").withFields(fieldError("code", "required"));
        }
        const ticket = await this.tickets.consume("oauth_link", code);
        const payload = ticket?.payload as OAuthLinkPayload | undefined;
        if (!ticket?.userId || !payload?.profile) {
            throw new OAuthAccountError("invalid_code", "The link code is not valid");
        }
        if (ticket.userId !== String(sessionUserId)) {
            throw new OAuthAccountError("link_session_mismatch", `The link was started by user ${ticket.userId}, not by the session that confirms it`);
        }
        await this.linkToAccount(ticket.userId, payload.profile, context);
        return payload.provider;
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

    /** Whether the email of [profile] may link to an account or create one (the definition of the provider can decide). */
    private trustsEmail(profile: OAuthProfile): boolean {
        const definition = getOAuthProviderDefinition(profile.provider);
        return definition?.trustsEmail ? definition.trustsEmail(profile) === true : profile.emailVerified === true;
    }

    /** The email that tells the owner of the account a login provider was linked (never thrown: it is a courtesy). */
    private async notifyLinked(user: User, provider: string): Promise<void> {
        await sendAccountEmail(user, ConstTemplate.OAUTH_LINKED_EMAIL, {
            provider: providerLabel(provider),
            when: new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC",
        });
    }

    /** A user has one account per provider: refuses a second one (409 provider_already_linked). */
    private async assertNoIdentityOfProvider(userId: string, provider: string): Promise<void> {
        const mine = (await this.identities.listForUser(userId)).find(identity => identity.provider === provider);
        if (mine) {
            throw new OAuthError("provider_already_linked", `The account already has a ${provider} account linked: unlink it first`);
        }
    }

    /** A logged-in user links a provider account (the link flow, once the session that asked has confirmed it). */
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
        await this.assertNoIdentityOfProvider(userId, profile.provider);
        try {
            await this.identities.link(userId, profile);
        } catch (error: any) {
            if (isDuplicate(error)) {
                // Two links at once: the unique indexes say which rule was broken
                const taken = await this.identities.findByProviderSubject(profile.provider, profile.subject);
                throw taken && taken.user_id !== userId
                    ? new OAuthError("identity_in_use", `That ${profile.provider} account is already linked to another user`)
                    : new OAuthError("provider_already_linked", `The account already has a ${profile.provider} account linked: unlink it first`);
            }
            throw error;
        }
        await eventBus.publish("oauth.linked", { userId, provider: profile.provider, method: "link", context });
        await this.notifyLinked(user, profile.provider);
    }

    /** The user of [profile] for a login (rules 1, 2 and 3 at the top of this file). */
    private async userForProfile(profile: OAuthProfile, context: EventContext, language: Language, retried: boolean = false): Promise<User> {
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
        if (!this.trustsEmail(profile)) {
            throw new OAuthError("email_not_verified", `${profile.provider} says the email is not verified`);
        }

        try {
            // 2. An account with the same (verified) email
            const existing = await this.users.getUserByEmailParam(profile.email);
            if (existing) {
                this.assertUsable(existing);
                await this.assertNoIdentityOfProvider(String(existing.id), profile.provider);
                await this.linkExisting(existing, profile);
                await eventBus.publish("oauth.linked", { userId: String(existing.id), provider: profile.provider, method: "email", context });
                await this.notifyLinked(existing, profile.provider);
                return existing;
            }

            // 3. A new account
            const created = await this.createAccount(profile, language);
            await eventBus.publish("user.registered", { userId: String(created.id), email: created.email, method: "oauth", provider: profile.provider, context });
            await eventBus.publish("oauth.linked", { userId: String(created.id), provider: profile.provider, method: "signup", context });
            return created;
        } catch (error: any) {
            // Two first logins of the same person at once: the second one finds what the first created
            if (isDuplicate(error) && !retried) {
                return this.userForProfile(profile, context, language, true);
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
    private async createAccount(profile: OAuthProfile, language: Language): Promise<User> {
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
        user.language = language;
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
