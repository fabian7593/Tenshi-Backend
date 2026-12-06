/*
    Public barrel of the OAuth layer: providers, their configuration and the token verification.
*/
// Social login: OAuth 2.0 / OpenID Connect providers (Adapter + Factory, like tenshi/ai)
export { OAuthProviderFactory, sharedJwksCache } from "tenshi/oauth/OAuthProviderFactory";
export type { OAuthProviderDependencies } from "tenshi/oauth/OAuthProviderFactory";
export { resolveOAuthProvider, configuredOAuthProviders, providerSettings } from "tenshi/oauth/OAuthConfig";
export type { ResolvedOAuthProvider } from "tenshi/oauth/OAuthConfig";
// The registry: a project adds its own login provider with registerOAuthProvider() before the server starts
export { registerOAuthProvider, unregisterOAuthProvider, getOAuthProviderDefinition, registeredOAuthProviders, RESERVED_OAUTH_PROVIDER_NAMES } from "tenshi/oauth/OAuthProviderRegistry";
export type { OAuthProviderDefinition, OAuthCreateDependencies } from "tenshi/oauth/OAuthProviderRegistry";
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
