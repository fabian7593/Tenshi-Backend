import { ResolvedOAuthProvider } from "tenshi/oauth/OAuthConfig";
import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { fetchJson, OAuthFetch, postForm } from "tenshi/oauth/OAuthHttp";
import { IOAuthProvider, OAuthAuthorizationRequest, OAuthCodeExchange, OAuthProfile } from "tenshi/oauth/providers/IOAuthProvider";

/*
    GitHub (OAuth 2, not OpenID Connect: there is no id_token). The code is exchanged for an access
    token, and the person is read from the GitHub API:

      GET /user          the id (subject), the name and the login
      GET /user/emails   the emails with "verified" and "primary": only a verified one is believed

    Register an "OAuth App" in GitHub (Settings, Developer settings) with the callback
    <backend>/auth/oauth/github/callback, and set OAUTH.PROVIDERS.GITHUB.CLIENT_ID / CLIENT_SECRET
    (TENSHI_OAUTH_GITHUB_CLIENT_SECRET). The access token is used only for these two calls and is
    never stored.
*/

interface GitHubEmail {
    email: string;
    primary: boolean;
    verified: boolean;
}

export class GitHubProvider implements IOAuthProvider {
    readonly usesOpenIdConnect = false;

    constructor(private readonly settings: ResolvedOAuthProvider,
                private readonly fetchImpl: OAuthFetch = (input, init) => fetch(input, init)) {}

    get name(): string {
        return this.settings.name;
    }

    authorizationUrl(request: OAuthAuthorizationRequest): string {
        const url = new URL(this.settings.authorizationUrl);
        url.searchParams.set("client_id", this.settings.clientId);
        url.searchParams.set("redirect_uri", this.settings.redirectUri);
        url.searchParams.set("scope", this.settings.scopes.join(" "));
        url.searchParams.set("state", request.state);
        if (request.codeChallenge) {
            url.searchParams.set("code_challenge", request.codeChallenge);
            url.searchParams.set("code_challenge_method", "S256");
        }
        return url.toString();
    }

    async exchangeCode(exchange: OAuthCodeExchange): Promise<OAuthProfile> {
        const fields: Record<string, string> = {
            client_id: this.settings.clientId,
            client_secret: this.settings.clientSecret,
            code: exchange.code,
            redirect_uri: this.settings.redirectUri,
        };
        if (exchange.codeVerifier) {
            fields.code_verifier = exchange.codeVerifier;
        }
        // GitHub answers 200 with { error } when the code is wrong: check the body, not only the status
        const tokens = await postForm(this.settings.tokenUrl, fields, this.settings.timeoutMs, this.fetchImpl);
        if (typeof tokens?.access_token !== "string" || tokens.access_token === "") {
            const code = typeof tokens?.error === "string" ? ` (error=${tokens.error.slice(0, 60)})` : "";
            throw new OAuthError("provider_error", `GitHub did not exchange the code${code}`);
        }

        const headers = {
            Authorization: `Bearer ${tokens.access_token}`,
            Accept: "application/vnd.github+json",
            // GitHub refuses API calls without a User-Agent
            "User-Agent": "Tenshi-Backend",
        };
        const user = await fetchJson(`${this.settings.apiUrl}/user`, { method: "GET", headers }, this.settings.timeoutMs, this.fetchImpl);
        if (user?.id === undefined || user?.id === null) {
            throw new OAuthError("provider_error", "GitHub answered /user without an id");
        }
        const emails = await fetchJson(`${this.settings.apiUrl}/user/emails`, { method: "GET", headers }, this.settings.timeoutMs, this.fetchImpl)
            .catch(() => []);

        const verified = (Array.isArray(emails) ? emails as GitHubEmail[] : []).filter(item => item?.verified === true && typeof item.email === "string");
        const chosen = verified.find(item => item.primary) ?? verified[0] ?? null;
        const [firstName, ...rest] = String(user.name ?? user.login ?? "").trim().split(/\s+/);

        return {
            provider: this.name,
            subject: String(user.id),
            // The public email of /user is NOT trusted: GitHub does not say it is verified
            email: chosen ? chosen.email.trim().toLowerCase() : null,
            emailVerified: chosen !== null,
            firstName: firstName ?? "",
            lastName: rest.join(" "),
        };
    }
}
