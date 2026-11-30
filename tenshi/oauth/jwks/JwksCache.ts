import { createPublicKey, KeyObject } from "crypto";
import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { fetchJson, OAuthFetch } from "tenshi/oauth/OAuthHttp";

/*
    The public keys a provider signs its id_tokens with (its JWKS, "JSON Web Key Set"), read from the
    provider and kept in memory for OAUTH.JWKS_CACHE_SECONDS.

    Providers rotate their keys: a token signed with a key id ("kid") that is not in the cache makes
    the cache read the set again, at most once every MIN_REFRESH_SECONDS (a flood of tokens with
    invented kids cannot make us hammer the provider).
*/

const MIN_REFRESH_SECONDS = 30;

interface CachedSet {
    keys: Array<{ kid: string | null; alg: string | null; key: KeyObject }>;
    fetchedAt: number;
    expiresAt: number;
}

export class JwksCache {
    private readonly sets = new Map<string, CachedSet>();
    private readonly loading = new Map<string, Promise<CachedSet>>();

    constructor(private readonly cacheSeconds: () => number = () => 3600,
                private readonly timeoutMs: () => number = () => 10000,
                private readonly fetchImpl: OAuthFetch = (input, init) => fetch(input, init)) {}

    /** The key to verify a token signed with [kid] and [alg] (RS256, ES256...). Throws OAuthError. */
    async getKey(jwksUrl: string, kid: string | null, alg: string): Promise<KeyObject> {
        let set = await this.setOf(jwksUrl, false);
        let found = this.pick(set, kid, alg);
        if (!found && Date.now() - set.fetchedAt > MIN_REFRESH_SECONDS * 1000) {
            // A key we have not seen: maybe the provider rotated its keys
            set = await this.setOf(jwksUrl, true);
            found = this.pick(set, kid, alg);
        }
        if (!found) {
            throw new OAuthError("invalid_id_token", `The id_token was signed with a key the provider does not publish (kid ${kid ?? "none"})`);
        }
        return found;
    }

    /** Forgets every key (tests). */
    clear(): void {
        this.sets.clear();
        this.loading.clear();
    }

    private pick(set: CachedSet, kid: string | null, alg: string): KeyObject | null {
        const family = alg.startsWith("ES") ? "ec" : "rsa";
        const candidates = set.keys.filter(entry =>
            entry.key.asymmetricKeyType === family && (entry.alg === null || entry.alg === alg));
        if (kid !== null) {
            return candidates.find(entry => entry.kid === kid)?.key ?? null;
        }
        // Without kid: only when there is exactly one key that fits
        return candidates.length === 1 ? candidates[0].key : null;
    }

    private async setOf(jwksUrl: string, forceRefresh: boolean): Promise<CachedSet> {
        const cached = this.sets.get(jwksUrl);
        if (cached && !forceRefresh && cached.expiresAt > Date.now()) {
            return cached;
        }
        // Requests that need the same set at the same time wait for one read
        let pending = this.loading.get(jwksUrl);
        if (!pending) {
            pending = this.load(jwksUrl).finally(() => this.loading.delete(jwksUrl));
            this.loading.set(jwksUrl, pending);
        }
        const loaded = await pending;
        this.sets.set(jwksUrl, loaded);
        return loaded;
    }

    private async load(jwksUrl: string): Promise<CachedSet> {
        if (!jwksUrl) {
            throw new OAuthError("not_configured", "The provider has no JWKS_URL to verify its id_tokens");
        }
        const json = await fetchJson(jwksUrl, { method: "GET", headers: { Accept: "application/json" } }, this.timeoutMs(), this.fetchImpl);
        const keys: CachedSet["keys"] = [];
        for (const jwk of Array.isArray(json?.keys) ? json.keys : []) {
            // Only signing keys of the two families we verify
            if ((jwk?.use !== undefined && jwk.use !== "sig") || (jwk?.kty !== "RSA" && jwk?.kty !== "EC")) continue;
            try {
                keys.push({
                    kid: typeof jwk.kid === "string" ? jwk.kid : null,
                    alg: typeof jwk.alg === "string" ? jwk.alg : null,
                    key: createPublicKey({ key: jwk, format: "jwk" }),
                });
            } catch {
                // A key we cannot read is skipped: the others may still verify the token
            }
        }
        const now = Date.now();
        return { keys, fetchedAt: now, expiresAt: now + Math.max(60, this.cacheSeconds()) * 1000 };
    }
}
