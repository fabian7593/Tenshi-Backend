import type { ResolvedOAuthProvider } from "tenshi/oauth/OAuthConfig";
import type { OAuthFetch } from "tenshi/oauth/OAuthHttp";
import type { JwksCache } from "tenshi/oauth/jwks/JwksCache";
import type { IOAuthProvider, OAuthProfile } from "tenshi/oauth/providers/IOAuthProvider";
import { BUILTIN_OAUTH_PROVIDERS } from "tenshi/oauth/BuiltinOAuthProviders";

/*
    The registry of login providers (Strategy + Registry, the idea of Passport.js and Auth.js).

    A provider is one definition: its name, its kind, its default addresses and scopes, and a function that
    creates the adapter (an IOAuthProvider). Nothing else of Tenshi knows which providers exist: the routes,
    the accounts, the sessions and the 2FA only ask the registry. Google, GitHub and LinkedIn are registered
    when this file loads (BuiltinOAuthProviders.ts); a project registers its own before the server starts:

        registerOAuthProvider({
            name: "acme", kind: "oidc",
            issuers: ["https://id.acme.example"],
            authorizationUrl: "https://id.acme.example/authorize", tokenUrl: "https://id.acme.example/token",
            jwksUrl: "https://id.acme.example/jwks", scopes: ["openid", "email", "profile"],
            create: (settings, dependencies) => new OidcProvider(settings, dependencies.keys, dependencies.fetchImpl),
        });

    and turns it on in OAUTH.PROVIDERS.ACME (TENSHI_OAUTH_ACME_CLIENT_ID / _CLIENT_SECRET / _REDIRECT_URI).
*/

/** What create() receives besides the settings. */
export interface OAuthCreateDependencies {
    /** The signing keys of the OpenID Connect providers (shared by the process) */
    keys: JwksCache;
    /** Tests pass a fetch double */
    fetchImpl?: OAuthFetch;
}

export interface OAuthProviderDefinition {
    /** Lower case, 2 to 30 characters of a-z, 0-9, "_" and "-" (the :provider of the routes and the name stored in the identities) */
    name: string;
    /** How the provider is written for people (in emails): "GitHub". Default: the name with a capital */
    label?: string;
    /** Free text that says how the person is identified: "oidc", "oauth2"... (informative; the adapter knows what to do) */
    kind: string;
    /** The accepted "iss" of the id_token (OpenID Connect); OAUTH.PROVIDERS.<NAME>.ISSUER replaces it */
    issuers?: string[];
    authorizationUrl: string;
    tokenUrl: string;
    /** OpenID Connect: where the signing keys are */
    jwksUrl?: string;
    /** OAuth 2: the REST API the adapter reads the person from */
    apiUrl?: string;
    /** The scopes asked when OAUTH.PROVIDERS.<NAME>.SCOPES is empty */
    scopes: string[];
    /** Creates the adapter of one provider with its resolved settings. */
    create(settings: ResolvedOAuthProvider, dependencies: OAuthCreateDependencies): IOAuthProvider;
    /**
     * Whether the email of [profile] may link to an account or create one. Default: the "emailVerified"
     * the adapter gave (an unverified email could belong to anybody).
     */
    trustsEmail?(profile: OAuthProfile): boolean;
}

/** The names of the routes of /auth/oauth: a provider cannot take them (the router would not know which one is meant). */
export const RESERVED_OAUTH_PROVIDER_NAMES: readonly string[] = Object.freeze([
    "identities", "exchange", "link", "start", "callback", "confirm", "unlink",
]);

const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,29}$/;

const definitions = new Map<string, OAuthProviderDefinition>();

/** OAUTH.PROVIDERS.<KEY> of a provider: its name in capitals, "-" written "_" (an environment variable has no "-"). */
export function oauthSettingsKey(name: string): string {
    return String(name).toUpperCase().replace(/-/g, "_");
}

/**
 * Adds a login provider. Throws an Error that says what to change when the name is not valid, is reserved or
 * is already registered, or when the definition lacks something it needs.
 */
export function registerOAuthProvider(definition: OAuthProviderDefinition): void {
    const name = definition?.name;
    if (typeof name !== "string" || !NAME_PATTERN.test(name)) {
        throw new Error(`Login provider name ${JSON.stringify(name)} is not valid: use 2 to 30 characters of a-z, 0-9, "_" and "-", starting with a letter or a digit.`);
    }
    if (RESERVED_OAUTH_PROVIDER_NAMES.includes(name)) {
        throw new Error(`Login provider name "${name}" is reserved: it is a route of /auth/oauth (${RESERVED_OAUTH_PROVIDER_NAMES.join(", ")}).`);
    }
    if (definitions.has(name)) {
        throw new Error(`Login provider "${name}" is already registered: a name is registered once.`);
    }
    const clash = Array.from(definitions.keys()).find(existing => oauthSettingsKey(existing) === oauthSettingsKey(name));
    if (clash) {
        throw new Error(`Login provider "${name}" would share OAUTH.PROVIDERS.${oauthSettingsKey(name)} with "${clash}": choose another name.`);
    }
    if (typeof definition.create !== "function") {
        throw new Error(`Login provider "${name}" needs a create(settings, dependencies) function that returns its adapter.`);
    }
    if (typeof definition.kind !== "string" || definition.kind.trim() === "") {
        throw new Error(`Login provider "${name}" needs a kind (for example "oidc" or "oauth2").`);
    }
    if (!Array.isArray(definition.scopes)) {
        throw new Error(`Login provider "${name}" needs its default scopes (an empty list is fine).`);
    }
    definitions.set(name, Object.freeze({ ...definition }));
}

/** Removes a provider (for tests: the providers of the application stay registered while the server runs). */
export function unregisterOAuthProvider(name: string): boolean {
    return definitions.delete(String(name).toLowerCase());
}

/** The definition of the provider [name] (case does not matter), or undefined. */
export function getOAuthProviderDefinition(name: string): OAuthProviderDefinition | undefined {
    return definitions.get(String(name ?? "").trim().toLowerCase());
}

/** The names of the registered providers, in the order they were registered. */
export function registeredOAuthProviders(): string[] {
    return Array.from(definitions.keys());
}

// Google, GitHub and LinkedIn: always there
BUILTIN_OAUTH_PROVIDERS.forEach(registerOAuthProvider);
