import type { OAuthProviderDefinition } from "tenshi/oauth/OAuthProviderRegistry";
import { GoogleProvider } from "tenshi/oauth/providers/GoogleProvider";
import { LinkedInProvider } from "tenshi/oauth/providers/LinkedInProvider";
import { GitHubProvider } from "tenshi/oauth/providers/GitHubProvider";

/*
    The three providers Tenshi has an adapter for, with their public addresses. OAuthProviderRegistry.ts
    registers them when it loads; they are plain definitions, the same shape a project uses for its own.
*/
export const BUILTIN_OAUTH_PROVIDERS: OAuthProviderDefinition[] = [
    {
        name: "google",
        label: "Google",
        kind: "oidc",
        // Google documents both forms of its issuer
        issuers: ["https://accounts.google.com", "accounts.google.com"],
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
        scopes: ["openid", "email", "profile"],
        create: (settings, dependencies) => new GoogleProvider(settings, dependencies.keys, dependencies.fetchImpl),
    },
    {
        name: "linkedin",
        label: "LinkedIn",
        kind: "oidc",
        issuers: ["https://www.linkedin.com/oauth"],
        authorizationUrl: "https://www.linkedin.com/oauth/v2/authorization",
        tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
        jwksUrl: "https://www.linkedin.com/oauth/openid/jwks",
        scopes: ["openid", "profile", "email"],
        create: (settings, dependencies) => new LinkedInProvider(settings, dependencies.keys, dependencies.fetchImpl),
    },
    {
        name: "github",
        label: "GitHub",
        kind: "oauth2",
        authorizationUrl: "https://github.com/login/oauth/authorize",
        tokenUrl: "https://github.com/login/oauth/access_token",
        apiUrl: "https://api.github.com",
        scopes: ["read:user", "user:email"],
        create: (settings, dependencies) => new GitHubProvider(settings, dependencies.fetchImpl),
    },
];
