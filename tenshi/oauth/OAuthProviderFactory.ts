import ConfigManager from "tenshi/config/ConfigManager";
import { resolveOAuthProvider, ResolvedOAuthProvider } from "tenshi/oauth/OAuthConfig";
import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { OAuthFetch } from "tenshi/oauth/OAuthHttp";
import { JwksCache } from "tenshi/oauth/jwks/JwksCache";
import { IOAuthProvider } from "tenshi/oauth/providers/IOAuthProvider";
import { getOAuthProviderDefinition } from "tenshi/oauth/OAuthProviderRegistry";

/*
    Picks the adapter of a login provider, like AIProviderFactory picks the AI provider and
    DBPersistanceFactory the database adapter:

        OAuthProviderFactory.forName("google")  ->  resolveOAuthProvider(OAUTH, "google")  ->  definition.create(...)

    The definitions come from the registry (registerOAuthProvider): any provider that is registered works here.

    The adapters are created once per provider and reused. useProvider() replaces one (a test double,
    or an adapter of the application's own).
*/

/** Extra pieces for the adapters (tests pass a fetch double). */
export interface OAuthProviderDependencies {
    fetchImpl?: OAuthFetch;
    keys?: JwksCache;
}

/** The signing keys of every OpenID Connect provider, shared by the adapters of this process. */
export const sharedJwksCache = new JwksCache(
    () => Number(ConfigManager.getInstance().getConfig().OAUTH?.JWKS_CACHE_SECONDS) || 3600,
    () => Number(ConfigManager.getInstance().getConfig().OAUTH?.TIMEOUT_MS) || 10000,
);

export class OAuthProviderFactory {
    private static readonly cache = new Map<string, IOAuthProvider>();
    private static readonly overrides = new Map<string, IOAuthProvider>();

    /** The adapter of one resolved provider. */
    static create(settings: ResolvedOAuthProvider, dependencies: OAuthProviderDependencies = {}): IOAuthProvider {
        const keys = dependencies.keys ?? sharedJwksCache;
        const definition = getOAuthProviderDefinition(settings.name);
        if (!definition) {
            throw new OAuthError("unknown_provider", `Login provider "${settings.name}" has no adapter.`);
        }
        return definition.create(settings, { keys, fetchImpl: dependencies.fetchImpl });
    }

    /** The adapter of the provider [name] of the configuration. Throws OAuthError when it cannot be used. */
    static forName(name: string): IOAuthProvider {
        const lower = String(name ?? "").trim().toLowerCase();
        const override = OAuthProviderFactory.overrides.get(lower);
        if (override) {
            return override;
        }
        // Resolved on every call: MODULES.oauth=false or a missing key is refused at once
        const settings = resolveOAuthProvider(ConfigManager.getInstance().getConfig().OAUTH, lower);
        // Keyed by the settings too: a changed configuration gets a new adapter
        const key = `${lower}|${JSON.stringify(settings)}`;
        const cached = OAuthProviderFactory.cache.get(key);
        if (cached) {
            return cached;
        }
        const provider = OAuthProviderFactory.create(settings);
        OAuthProviderFactory.cache.set(key, provider);
        return provider;
    }

    /** Uses [provider] for [name] from now on (null removes the replacement). */
    static useProvider(name: string, provider: IOAuthProvider | null): void {
        const lower = String(name).toLowerCase();
        if (provider === null) {
            OAuthProviderFactory.overrides.delete(lower);
        } else {
            OAuthProviderFactory.overrides.set(lower, provider);
        }
    }

    /** Forgets the created adapters but keeps the replacements (the configuration changed while running). */
    static clearCache(): void {
        OAuthProviderFactory.cache.clear();
    }

    /** Forgets the created adapters, the replacements and the cached keys (the configuration is read again). */
    static reset(): void {
        OAuthProviderFactory.cache.clear();
        OAuthProviderFactory.overrides.clear();
        sharedJwksCache.clear();
    }
}
