import { ResolvedOAuthProvider } from "tenshi/oauth/OAuthConfig";
import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { OAuthFetch, postForm } from "tenshi/oauth/OAuthHttp";
import { JwksCache } from "tenshi/oauth/jwks/JwksCache";
import { verifyIdToken } from "tenshi/oauth/jwks/verifyIdToken";
import { IOAuthProvider, OAuthAuthorizationRequest, OAuthCodeExchange, OAuthProfile } from "tenshi/oauth/providers/IOAuthProvider";

/*
    A provider of OpenID Connect (the "authorization code" flow with PKCE):

      1. authorizationUrl(): the browser goes to the provider with client_id, redirect_uri, scope,
         state, nonce and the PKCE challenge;
      2. the provider sends the browser back to REDIRECT_URI with ?code=&state=;
      3. exchangeCode(): the code (+ PKCE verifier + client secret) is exchanged at the token endpoint
         for an id_token, which is verified (see verifyIdToken.ts) before it is believed.

    Google and LinkedIn are this class with their own reading of the claims (profileFromClaims).
*/

/** "true", true, 1: some providers send email_verified as text. */
export function isTrue(value: unknown): boolean {
    return value === true || value === 1 || value === "true";
}

export class OidcProvider implements IOAuthProvider {
    readonly usesOpenIdConnect = true;

    constructor(protected readonly settings: ResolvedOAuthProvider,
                protected readonly keys: JwksCache,
                protected readonly fetchImpl: OAuthFetch = (input, init) => fetch(input, init)) {}

    get name(): string {
        return this.settings.name;
    }

    authorizationUrl(request: OAuthAuthorizationRequest): string {
        const url = new URL(this.settings.authorizationUrl);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("client_id", this.settings.clientId);
        url.searchParams.set("redirect_uri", this.settings.redirectUri);
        url.searchParams.set("scope", this.settings.scopes.join(" "));
        url.searchParams.set("state", request.state);
        url.searchParams.set("nonce", request.nonce);
        if (request.codeChallenge) {
            url.searchParams.set("code_challenge", request.codeChallenge);
            url.searchParams.set("code_challenge_method", "S256");
        }
        return url.toString();
    }

    async exchangeCode(exchange: OAuthCodeExchange): Promise<OAuthProfile> {
        const fields: Record<string, string> = {
            grant_type: "authorization_code",
            code: exchange.code,
            redirect_uri: this.settings.redirectUri,
            client_id: this.settings.clientId,
            client_secret: this.settings.clientSecret,
        };
        if (exchange.codeVerifier) {
            fields.code_verifier = exchange.codeVerifier;
        }
        const tokens = await postForm(this.settings.tokenUrl, fields, this.settings.timeoutMs, this.fetchImpl);
        if (typeof tokens?.id_token !== "string") {
            throw new OAuthError("provider_error", `${this.name} answered the code without an id_token (is "openid" in SCOPES?)`);
        }
        const claims = await verifyIdToken(tokens.id_token, this.settings.jwksUrl, {
            issuers: this.settings.issuers, audience: this.settings.clientId, nonce: exchange.nonce,
        }, this.keys);
        return this.profileFromClaims(claims);
    }

    /** Who logged in, from the verified claims (the standard claims of OpenID Connect). */
    protected profileFromClaims(claims: Record<string, any>): OAuthProfile {
        const email = typeof claims.email === "string" && claims.email.trim() !== "" ? claims.email.trim().toLowerCase() : null;
        return {
            provider: this.name,
            subject: String(claims.sub),
            email,
            emailVerified: email !== null && isTrue(claims.email_verified),
            firstName: String(claims.given_name ?? claims.name ?? "").trim(),
            lastName: String(claims.family_name ?? "").trim(),
        };
    }
}
