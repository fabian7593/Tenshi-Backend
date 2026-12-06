import { OAuthConfig, OAuthProviderConfig } from "tenshi/config/ConfigManager";
import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { getOAuthProviderDefinition, oauthSettingsKey, registeredOAuthProviders } from "tenshi/oauth/OAuthProviderRegistry";

/*
    How OAUTH.PROVIDERS.<NAME> becomes the settings of one provider adapter.

      CLIENT_ID / CLIENT_SECRET / REDIRECT_URI     from the configuration (the secret by environment:
                                                   TENSHI_OAUTH_<NAME>_CLIENT_SECRET)
      SCOPES                                       empty = the usual ones of the registered provider
      ISSUER, AUTHORIZATION_URL, TOKEN_URL,        empty = the addresses of the registered provider (see
      JWKS_URL, API_URL                            OAuthProviderRegistry.ts); the tests point them to a
                                                   fake provider on this machine

    Which providers exist is the registry's business (registerOAuthProvider): this file only joins the
    definition of a provider with its OAUTH.PROVIDERS.<NAME> settings, for any registered provider.

    USERINFO_URL was resolved here in 2.0 but no adapter used it (they read the id_token or the API_URL):
    it is gone, and a leftover key in a configuration file is ignored.
*/

/** Everything an adapter needs about one provider. */
export interface ResolvedOAuthProvider {
    /** Lower case: "google", "github", "linkedin"... (the :provider of the routes) */
    name: string;
    /** From the definition of the provider: "oidc", "oauth2"... */
    kind: string;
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
    apiUrl: string;
    timeoutMs: number;
}

/** OAUTH.PROVIDERS.<NAME> by name, without caring about capitals (GOOGLE, google...) and with "-" read as "_" (MY_IDP is "my-idp"). */
export function providerSettings(oauth: OAuthConfig, name: string): OAuthProviderConfig | null {
    const wanted = oauthSettingsKey(String(name).trim());
    const key = Object.keys(oauth.PROVIDERS ?? {}).find(existing => oauthSettingsKey(existing) === wanted);
    return key ? oauth.PROVIDERS[key] : null;
}

function text(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/**
 * The settings of the provider [name]. It is read on every request (the configuration can change
 * while the server runs). Throws OAuthError when it cannot be used:
 *   "disabled"         MODULES.oauth or OAUTH.PROVIDERS.<NAME>.ENABLED is false;
 *   "unknown_provider" no provider with that name is registered;
 *   "not_configured"   it is on but CLIENT_ID, CLIENT_SECRET or REDIRECT_URI is empty.
 */
export function resolveOAuthProvider(oauth: OAuthConfig, name: string): ResolvedOAuthProvider {
    const lower = String(name ?? "").trim().toLowerCase();
    if (!isModuleActive("oauth")) {
        throw new OAuthError("disabled", "Social login is off (MODULES.oauth is false)");
    }
    const known = getOAuthProviderDefinition(lower);
    if (!known) {
        throw new OAuthError("unknown_provider",
            `There is no login provider "${lower}". Use one of: ${registeredOAuthProviders().join(", ")}.`);
    }
    const key = oauthSettingsKey(lower);
    const settings = providerSettings(oauth, lower);
    if (!settings || settings.ENABLED !== true) {
        throw new OAuthError("disabled", `The login provider ${lower} is off (OAUTH.PROVIDERS.${key}.ENABLED is false)`);
    }
    if (text(settings.CLIENT_ID) === "" || text(settings.CLIENT_SECRET) === "") {
        throw new OAuthError("not_configured",
            `OAUTH.PROVIDERS.${key} needs CLIENT_ID and CLIENT_SECRET ` +
            `(TENSHI_OAUTH_${key}_CLIENT_ID and TENSHI_OAUTH_${key}_CLIENT_SECRET)`);
    }
    if (text(settings.REDIRECT_URI) === "") {
        throw new OAuthError("not_configured", `OAUTH.PROVIDERS.${key}.REDIRECT_URI is empty: ` +
            `set it to <backend>/auth/oauth/${lower}/callback (the same address registered at the provider)`);
    }
    const issuer = text(settings.ISSUER);
    return {
        name: lower,
        kind: known.kind,
        clientId: text(settings.CLIENT_ID),
        clientSecret: text(settings.CLIENT_SECRET),
        redirectUri: text(settings.REDIRECT_URI),
        scopes: settings.SCOPES && settings.SCOPES.length > 0 ? settings.SCOPES : [...known.scopes],
        pkce: settings.PKCE !== false,
        issuers: issuer !== "" ? [issuer] : [...(known.issuers ?? [])],
        authorizationUrl: text(settings.AUTHORIZATION_URL) || known.authorizationUrl,
        tokenUrl: text(settings.TOKEN_URL) || known.tokenUrl,
        jwksUrl: text(settings.JWKS_URL) || known.jwksUrl || "",
        apiUrl: (text(settings.API_URL) || known.apiUrl || "").replace(/\/+$/, ""),
        timeoutMs: Number(oauth.TIMEOUT_MS) || 10000,
    };
}

/** The names of the providers that are on and ready to use (registered, ENABLED and with a CLIENT_ID). */
export function configuredOAuthProviders(oauth: OAuthConfig): string[] {
    if (!isModuleActive("oauth")) return [];
    return registeredOAuthProviders().filter(name => {
        const settings = providerSettings(oauth, name);
        return settings?.ENABLED === true && text(settings.CLIENT_ID) !== "";
    });
}
