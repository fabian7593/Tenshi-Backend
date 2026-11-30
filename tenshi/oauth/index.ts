/*
    Public barrel of the OAuth layer: providers, their configuration and the token verification.
*/
// Social login: OAuth 2.0 / OpenID Connect providers (Adapter + Factory, like tenshi/ai)
export { OAuthProviderFactory, sharedJwksCache } from "tenshi/oauth/OAuthProviderFactory";
export type { OAuthProviderDependencies } from "tenshi/oauth/OAuthProviderFactory";
export { KNOWN_OAUTH_PROVIDERS, resolveOAuthProvider, configuredOAuthProviders } from "tenshi/oauth/OAuthConfig";
export type { ResolvedOAuthProvider, OAuthProviderKind } from "tenshi/oauth/OAuthConfig";
export { OAuthError } from "tenshi/oauth/OAuthErrors";
export type { OAuthErrorCode } from "tenshi/oauth/OAuthErrors";
export { createPkcePair } from "tenshi/oauth/Pkce";
export { JwksCache } from "tenshi/oauth/jwks/JwksCache";
export { verifyIdToken } from "tenshi/oauth/jwks/verifyIdToken";
export type { IOAuthProvider, OAuthProfile, OAuthAuthorizationRequest, OAuthCodeExchange } from "tenshi/oauth/providers/IOAuthProvider";
export { OidcProvider } from "tenshi/oauth/providers/OidcProvider";
export { GoogleProvider } from "tenshi/oauth/providers/GoogleProvider";
export { LinkedInProvider } from "tenshi/oauth/providers/LinkedInProvider";
export { GitHubProvider } from "tenshi/oauth/providers/GitHubProvider";
