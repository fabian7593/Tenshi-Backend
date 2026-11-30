import { OAuthConfig, OAuthProviderConfig } from "tenshi/config/ConfigManager";
import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";

/*
    How OAUTH.PROVIDERS.<NAME> becomes the settings of one provider adapter.

      CLIENT_ID / CLIENT_SECRET / REDIRECT_URI     from the configuration (the secret by environment:
                                                   TENSHI_OAUTH_<NAME>_CLIENT_SECRET)
      SCOPES                                       empty = the usual ones below
      ISSUER, AUTHORIZATION_URL, TOKEN_URL,        empty = the known addresses below; the tests point
      JWKS_URL, USERINFO_URL, API_URL              them to a fake provider on this machine
*/

/** "oidc" = OpenID Connect (an id_token signed by the provider); "github" = OAuth 2 + the GitHub API. */
export type OAuthProviderKind = "oidc" | "github";

interface KnownProvider {
    kind: OAuthProviderKind;
    issuers: string[];
    authorizationUrl: string;
    tokenUrl: string;
    jwksUrl: string;
    userInfoUrl: string;
    apiUrl: string;
    scopes: string[];
}

/** The providers Tenshi has an adapter for, with their public addresses. */
export const KNOWN_OAUTH_PROVIDERS: Readonly<Record<string, KnownProvider>> = Object.freeze({
    google: {
        kind: "oidc",
        // Google documents both forms of its issuer
        issuers: ["https://accounts.google.com", "accounts.google.com"],
        authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        jwksUrl: "https://www.googleapis.com/oauth2/v3/certs",
        userInfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
        apiUrl: "",
        scopes: ["openid", "email", "profile"],
    },
    linkedin: {
        kind: "oidc",
        issuers: ["https://www.linkedin.com/oauth"],
        authorizationUrl: "https://www.linkedin.com/oauth/v2/authorization",
        tokenUrl: "https://www.linkedin.com/oauth/v2/accessToken",
        jwksUrl: "https://www.linkedin.com/oauth/openid/jwks",
        userInfoUrl: "https://api.linkedin.com/v2/userinfo",
        apiUrl: "",
        scopes: ["openid", "profile", "email"],
    },
    github: {
        kind: "github",
        issuers: [],
        authorizationUrl: "https://github.com/login/oauth/authorize",
        tokenUrl: "https://github.com/login/oauth/access_token",
        jwksUrl: "",
        userInfoUrl: "",
        apiUrl: "https://api.github.com",
        scopes: ["read:user", "user:email"],
    },
});

/** Everything an adapter needs about one provider. */
export interface ResolvedOAuthProvider {
    /** Lower case: "google", "github", "linkedin" (the :provider of the routes) */
    name: string;
    kind: OAuthProviderKind;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    scopes: string[];
    pkce: boolean;
    /** The accepted "iss" of the id_token (OpenID Connect) */
    issuers: string[];
    authorizationUrl: string;
    tokenUrl: string;
    jwksUrl: string;
    userInfoUrl: string;
    apiUrl: string;
    timeoutMs: number;
}

/** OAUTH.PROVIDERS.<NAME> by name, without caring about capitals (GOOGLE, google...). */
export function providerSettings(oauth: OAuthConfig, name: string): OAuthProviderConfig | null {
    const key = Object.keys(oauth.PROVIDERS ?? {}).find(existing => existing.toLowerCase() === String(name).toLowerCase());
    return key ? oauth.PROVIDERS[key] : null;
}

function text(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/**
 * The settings of the provider [name]. It is read on every request (the configuration can change
 * while the server runs). Throws OAuthError when it cannot be used:
 *   "disabled"         MODULES.oauth or OAUTH.PROVIDERS.<NAME>.ENABLED is false;
 *   "unknown_provider" Tenshi has no adapter for it;
 *   "not_configured"   it is on but CLIENT_ID, CLIENT_SECRET or REDIRECT_URI is empty.
 */
export function resolveOAuthProvider(oauth: OAuthConfig, name: string): ResolvedOAuthProvider {
    const lower = String(name ?? "").trim().toLowerCase();
    if (!isModuleActive("oauth")) {
        throw new OAuthError("disabled", "Social login is off (MODULES.oauth is false)");
    }
    const known = KNOWN_OAUTH_PROVIDERS[lower];
    if (!known) {
        throw new OAuthError("unknown_provider",
            `There is no login provider "${lower}". Use one of: ${Object.keys(KNOWN_OAUTH_PROVIDERS).join(", ")}.`);
    }
    const settings = providerSettings(oauth, lower);
    if (!settings || settings.ENABLED !== true) {
        throw new OAuthError("disabled", `The login provider ${lower} is off (OAUTH.PROVIDERS.${lower.toUpperCase()}.ENABLED is false)`);
    }
    if (text(settings.CLIENT_ID) === "" || text(settings.CLIENT_SECRET) === "") {
        throw new OAuthError("not_configured",
            `OAUTH.PROVIDERS.${lower.toUpperCase()} needs CLIENT_ID and CLIENT_SECRET ` +
            `(TENSHI_OAUTH_${lower.toUpperCase()}_CLIENT_ID and TENSHI_OAUTH_${lower.toUpperCase()}_CLIENT_SECRET)`);
    }
    if (text(settings.REDIRECT_URI) === "") {
        throw new OAuthError("not_configured", `OAUTH.PROVIDERS.${lower.toUpperCase()}.REDIRECT_URI is empty: ` +
            `set it to <backend>/auth/oauth/${lower}/callback (the same address registered at the provider)`);
    }
    const issuer = text(settings.ISSUER);
    return {
        name: lower,
        kind: known.kind,
        clientId: text(settings.CLIENT_ID),
        clientSecret: text(settings.CLIENT_SECRET),
        redirectUri: text(settings.REDIRECT_URI),
        scopes: settings.SCOPES && settings.SCOPES.length > 0 ? settings.SCOPES : known.scopes,
        pkce: settings.PKCE !== false,
        issuers: issuer !== "" ? [issuer] : known.issuers,
        authorizationUrl: text(settings.AUTHORIZATION_URL) || known.authorizationUrl,
        tokenUrl: text(settings.TOKEN_URL) || known.tokenUrl,
        jwksUrl: text(settings.JWKS_URL) || known.jwksUrl,
        userInfoUrl: text(settings.USERINFO_URL) || known.userInfoUrl,
        apiUrl: (text(settings.API_URL) || known.apiUrl).replace(/\/+$/, ""),
        timeoutMs: Number(oauth.TIMEOUT_MS) || 10000,
    };
}

/** The names of the providers that are on and ready to use (a known adapter, ENABLED and a CLIENT_ID). */
export function configuredOAuthProviders(oauth: OAuthConfig): string[] {
    if (!isModuleActive("oauth")) return [];
    return Object.keys(KNOWN_OAUTH_PROVIDERS).filter(name => {
        const settings = providerSettings(oauth, name);
        return settings?.ENABLED === true && text(settings.CLIENT_ID) !== "";
    });
}
