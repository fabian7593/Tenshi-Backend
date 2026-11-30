/*
    The interface of every login provider: the same idea as IAIProvider for the AI providers and
    IDatabaseAdapter for the databases.

        IOAuthProvider  <-  OidcProvider      (OpenID Connect: code -> tokens -> signed id_token)
                              <- GoogleProvider
                              <- LinkedInProvider
                        <-  GitHubProvider    (OAuth 2: code -> access token -> GitHub API)

    OAuthProviderFactory picks the adapter from the configuration (OAUTH.PROVIDERS). The adapters only
    talk to the provider; the state, the users and the identities are the job of the auth module.
*/

/** What goes in the authorization URL. */
export interface OAuthAuthorizationRequest {
    /** Random, single use: it comes back in the callback and proves the login started here */
    state: string;
    /** Random: OpenID Connect providers copy it into the id_token (it stops replayed tokens) */
    nonce: string;
    /** PKCE S256 challenge (null when PKCE is off for this provider) */
    codeChallenge: string | null;
}

/** What the callback gives to exchange. */
export interface OAuthCodeExchange {
    code: string;
    /** The PKCE verifier kept in the state (null when PKCE is off) */
    codeVerifier: string | null;
    /** The nonce kept in the state: the id_token must carry the same one */
    nonce: string;
}

/** The person as the provider describes them (only what Tenshi needs). */
export interface OAuthProfile {
    /** "google", "github", "linkedin" */
    provider: string;
    /** The stable id of the person at the provider */
    subject: string;
    email: string | null;
    /** Only true when the provider says so: an unverified email never links nor creates accounts */
    emailVerified: boolean;
    firstName: string;
    lastName: string;
}

export interface IOAuthProvider {
    readonly name: string;
    /** true when the identity comes from a signed id_token (OpenID Connect) */
    readonly usesOpenIdConnect: boolean;

    /** The address of the provider's login page the browser is sent to. */
    authorizationUrl(request: OAuthAuthorizationRequest): string;

    /** Exchanges the code of the callback and answers who logged in. Throws OAuthError. */
    exchangeCode(exchange: OAuthCodeExchange): Promise<OAuthProfile>;
}
