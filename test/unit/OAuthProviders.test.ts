import { JwksCache } from '@TenshiJS/oauth/jwks/JwksCache';
import { verifyIdToken } from '@TenshiJS/oauth/jwks/verifyIdToken';
import { configuredOAuthProviders, resolveOAuthProvider, providerSettings } from '@TenshiJS/oauth/OAuthConfig';
import {
    getOAuthProviderDefinition, registerOAuthProvider, registeredOAuthProviders, RESERVED_OAUTH_PROVIDER_NAMES, unregisterOAuthProvider,
} from '@TenshiJS/oauth/OAuthProviderRegistry';
import { OidcProvider } from '@TenshiJS/oauth/providers/OidcProvider';
import { OAuthError } from '@TenshiJS/oauth/OAuthErrors';
import { fetchJson, postForm } from '@TenshiJS/oauth/OAuthHttp';
import { OAuthProviderFactory } from '@TenshiJS/oauth/OAuthProviderFactory';
import { GoogleProvider } from '@TenshiJS/oauth/providers/GoogleProvider';
import { LinkedInProvider } from '@TenshiJS/oauth/providers/LinkedInProvider';
import { GitHubProvider } from '@TenshiJS/oauth/providers/GitHubProvider';
import { isTrue } from '@TenshiJS/oauth/providers/OidcProvider';
import { applyEnvOverrides, normalizeOAuthConfig } from '@TenshiJS/config/ConfigManager';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { newEcKey, newRsaKey, signJwt, unsignedJwt } from '../support/oauthTestKeys';
import { FakeOAuthServer } from '../support/FakeOAuthServer';

const JWKS_URL = 'https://idp.test/jwks';
const NOW = 1_800_000_000;

/** A fetch double that answers by URL and records the calls (no network). */
function fakeFetch(routes: Record<string, (init?: RequestInit) => { status?: number; body: unknown }>) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const impl = async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        const route = Object.keys(routes).find(prefix => url.startsWith(prefix));
        if (!route) throw new TypeError('fetch failed');
        const { status = 200, body } = routes[route](init);
        return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    };
    return { impl, calls };
}

describe('verifyIdToken: signature (JWKS), iss, aud, exp, nonce', () => {
    const key = newRsaKey('k1');
    const other = newRsaKey('k1');
    const claims = { iss: 'https://idp.test', aud: 'client-1', sub: 'person-1', nonce: 'n-1', exp: NOW + 300, iat: NOW, email: 'ana@example.com' };
    const expected = { issuers: ['https://idp.test'], audience: 'client-1', nonce: 'n-1', nowSeconds: NOW };
    const cacheFor = (keys: any[]) => new JwksCache(() => 3600, () => 1000, fakeFetch({ [JWKS_URL]: () => ({ body: { keys } }) }).impl);

    it('accepts a token signed by a key of the JWKS (RS256 and ES256)', async () => {
        await expect(verifyIdToken(signJwt(key, claims), JWKS_URL, expected, cacheFor([key.jwk]))).resolves.toEqual(expect.objectContaining({ sub: 'person-1' }));
        const ec = newEcKey('e1');
        await expect(verifyIdToken(signJwt(ec, claims), JWKS_URL, expected, cacheFor([ec.jwk]))).resolves.toEqual(expect.objectContaining({ sub: 'person-1' }));
        // Without kid, one key of the family is enough
        await expect(verifyIdToken(signJwt(key, claims, { kid: undefined }), JWKS_URL, expected, cacheFor([key.jwk]))).resolves.toBeTruthy();
    });

    it.each([
        ['another key with the same kid', () => signJwt(other, claims), /signature does not match/],
        ['alg none', () => unsignedJwt(claims), /algorithm "none"/],
        ['HS256', () => signJwt(key, claims, { alg: 'HS256' }), /algorithm "HS256"/],
        ['another issuer', () => signJwt(key, { ...claims, iss: 'https://evil.test' }), /\(iss\)/],
        ['another audience', () => signJwt(key, { ...claims, aud: 'client-2' }), /\(aud\)/],
        ['several audiences without azp', () => signJwt(key, { ...claims, aud: ['client-1', 'client-2'] }), /azp/],
        ['expired', () => signJwt(key, { ...claims, exp: NOW - 120 }), /expired/],
        ['issued in the future', () => signJwt(key, { ...claims, iat: NOW + 600 }), /future/],
        ['another nonce', () => signJwt(key, { ...claims, nonce: 'n-2' }), /nonce/],
        ['no nonce', () => signJwt(key, { ...claims, nonce: undefined }), /nonce/],
        ['no subject', () => signJwt(key, { ...claims, sub: '' }), /subject/],
        ['not a JWT', () => 'abc', /did not send a JWT/],
        ['a header that is not JSON', () => 'bm90IGpzb24.e30.sig', /header is not JSON/],
    ])('refuses %s', async (_name, token, message) => {
        const failure = await verifyIdToken(token(), JWKS_URL, expected, cacheFor([key.jwk])).catch(error => error);
        expect(failure).toBeInstanceOf(OAuthError);
        expect(failure.code).toBe('invalid_id_token');
        expect(failure.message).toMatch(message);
    });

    it('accepts several audiences when azp is this application', async () => {
        await expect(verifyIdToken(signJwt(key, { ...claims, aud: ['client-1', 'x'], azp: 'client-1' }), JWKS_URL, expected, cacheFor([key.jwk]))).resolves.toBeTruthy();
    });

    it('reads the JWKS once, and again for an unknown kid only after a while (key rotation)', async () => {
        const rotated = newRsaKey('k2');
        let served: any[] = [key.jwk];
        const fetchDouble = fakeFetch({ [JWKS_URL]: () => ({ body: { keys: served } }) });
        const cache = new JwksCache(() => 3600, () => 1000, fetchDouble.impl);
        await verifyIdToken(signJwt(key, claims), JWKS_URL, expected, cache);
        await verifyIdToken(signJwt(key, claims), JWKS_URL, expected, cache);
        expect(fetchDouble.calls).toHaveLength(1);

        served = [key.jwk, rotated.jwk, { kty: 'oct', k: 'x' }, { kty: 'RSA', use: 'enc' }, { kty: 'RSA', kid: 'broken', n: '!', e: 'AQAB' }];
        // Just read: an unknown kid is refused without asking again (a flood of invented kids cannot hammer the provider)
        await expect(verifyIdToken(signJwt(rotated, claims), JWKS_URL, expected, cache)).rejects.toThrow(/does not publish/);
        expect(fetchDouble.calls).toHaveLength(1);

        const spy = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
        try {
            await expect(verifyIdToken(signJwt(rotated, claims), JWKS_URL, expected, cache)).resolves.toBeTruthy();
            expect(fetchDouble.calls).toHaveLength(2);
        } finally {
            spy.mockRestore();
        }
        cache.clear();
    });

    it('a JWKS that cannot be read is a provider error; no JWKS_URL is a configuration error', async () => {
        const down = new JwksCache(() => 3600, () => 1000, fakeFetch({ [JWKS_URL]: () => ({ status: 500, body: 'oops' }) }).impl);
        await expect(verifyIdToken(signJwt(key, claims), JWKS_URL, expected, down)).rejects.toMatchObject({ code: 'provider_error' });
        await expect(down.getKey('', 'k1', 'RS256')).rejects.toMatchObject({ code: 'not_configured' });
    });
});

describe('OAuthHttp', () => {
    it('answers JSON, and errors with the host and status only (never the body sent)', async () => {
        const ok = fakeFetch({ 'https://p.test/ok': () => ({ body: { a: 1 } }), 'https://p.test/bad': () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'secret stuff' } }),
                               'https://p.test/html': () => ({ body: '<html>' }) });
        await expect(fetchJson('https://p.test/ok', {}, 1000, ok.impl)).resolves.toEqual({ a: 1 });
        const failure = await postForm('https://p.test/bad', { client_secret: 'sss', code: 'ccc' }, 1000, ok.impl).catch(e => e);
        expect(failure.message).toBe('The login provider at p.test answered 400 (error=invalid_grant)');
        expect(failure.message).not.toMatch(/sss|ccc|secret stuff/);
        expect(String(ok.calls[1].init?.body)).toContain('client_secret=sss');
        await expect(fetchJson('https://p.test/html', {}, 1000, ok.impl)).rejects.toThrow(/answered 200/);
        await expect(fetchJson('https://down.test/x', {}, 1000, ok.impl)).rejects.toThrow(/cannot be reached/);
        const slow = async (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })));
        });
        await expect(fetchJson('https://slow.test/x', {}, 20, slow)).rejects.toThrow(/no answer in 20 ms/);
        await expect(fetchJson('not a url', {}, 20, slow as any)).rejects.toThrow(/an invalid address/);
    });
});

// The module oauth is on for every test of this file (MODULES.oauth), and as it was after them
// (set when the file loads: some tests build their providers while the suite is collected)
const oauthModules = ConfigManager.getInstance().getConfig().MODULES;
const oauthWasOn = oauthModules.oauth;
oauthModules.oauth = true;
afterAll(() => { oauthModules.oauth = oauthWasOn; });

describe('resolveOAuthProvider and the factory', () => {
    const oauth = (providers: Record<string, any>) => normalizeOAuthConfig({ PROVIDERS: providers });
    const google = { ENABLED: true, CLIENT_ID: 'id', CLIENT_SECRET: 'secret', REDIRECT_URI: 'https://api.example.com/auth/oauth/google/callback' };
    // The module oauth is on for these tests (MODULES.oauth), and as it was after them
    const modules = ConfigManager.getInstance().getConfig().MODULES;
    const wasOn = modules.oauth;
    beforeEach(() => { modules.oauth = true; });
    afterAll(() => { modules.oauth = wasOn; });

    it('says why a provider cannot be used: off, unknown, without keys, without redirect', () => {
        modules.oauth = false;
        expect(() => resolveOAuthProvider(oauth({ GOOGLE: google }), 'google')).toThrow(expect.objectContaining({ code: 'disabled' }));
        modules.oauth = true;
        expect(() => resolveOAuthProvider(oauth({}), 'myspace')).toThrow(expect.objectContaining({ code: 'unknown_provider' }));
        expect(() => resolveOAuthProvider(oauth({}), 'google')).toThrow(expect.objectContaining({ code: 'disabled' }));
        expect(() => resolveOAuthProvider(oauth({ GOOGLE: { ...google, ENABLED: false } }), 'google')).toThrow(/ENABLED is false/);
        expect(() => resolveOAuthProvider(oauth({ GOOGLE: { ...google, CLIENT_SECRET: '' } }), 'google')).toThrow(/TENSHI_OAUTH_GOOGLE_CLIENT_SECRET/);
        expect(() => resolveOAuthProvider(oauth({ GOOGLE: { ...google, REDIRECT_URI: '' } }), 'google')).toThrow(/REDIRECT_URI is empty/);
    });

    it('fills the known addresses and scopes, and takes the overrides (a test server)', () => {
        const resolved = resolveOAuthProvider(oauth({ google: google }), 'GOOGLE');
        expect(resolved).toEqual(expect.objectContaining({
            name: 'google', kind: 'oidc', pkce: true, scopes: ['openid', 'email', 'profile'],
            issuers: getOAuthProviderDefinition('google')!.issuers, tokenUrl: getOAuthProviderDefinition('google')!.tokenUrl,
        }));
        const custom = resolveOAuthProvider(oauth({ GITHUB: { ...google, PKCE: false, SCOPES: ['read:user'], API_URL: 'http://127.0.0.1:9/api/', ISSUER: 'x' } }), 'github');
        expect(custom).toEqual(expect.objectContaining({ kind: 'oauth2', pkce: false, scopes: ['read:user'], apiUrl: 'http://127.0.0.1:9/api', issuers: ['x'] }));
        expect(configuredOAuthProviders(oauth({ GOOGLE: google, GITHUB: { ...google, ENABLED: false }, LINKEDIN: { ENABLED: true } }))).toEqual(['google']);
        modules.oauth = false;
        expect(configuredOAuthProviders(oauth({ GOOGLE: google }))).toEqual([]);
        modules.oauth = true;
        expect(providerSettings(oauth({ GOOGLE: google }), 'Google')?.CLIENT_ID).toBe('id');
        expect(isTrue('true') && isTrue(true) && isTrue(1) && !isTrue('false')).toBe(true);
    });

    it('creates the adapter of each provider, reuses it, and lets a test replace it', () => {
        const config = ConfigManager.getInstance().getConfig();
        const original = config.OAUTH;
        config.OAUTH = oauth({ GOOGLE: google, GITHUB: google, LINKEDIN: google });
        try {
            expect(OAuthProviderFactory.forName('google')).toBeInstanceOf(GoogleProvider);
            expect(OAuthProviderFactory.forName('google')).toBe(OAuthProviderFactory.forName('Google'));
            expect(OAuthProviderFactory.forName('github')).toBeInstanceOf(GitHubProvider);
            expect(OAuthProviderFactory.forName('linkedin')).toBeInstanceOf(LinkedInProvider);
            const double: any = { name: 'google' };
            OAuthProviderFactory.useProvider('google', double);
            expect(OAuthProviderFactory.forName('google')).toBe(double);
            OAuthProviderFactory.clearCache();
            expect(OAuthProviderFactory.forName('google')).toBe(double);
            OAuthProviderFactory.useProvider('google', null);
            expect(OAuthProviderFactory.forName('google')).toBeInstanceOf(GoogleProvider);
            expect(() => OAuthProviderFactory.create({ ...resolveOAuthProvider(config.OAUTH, 'google'), name: 'other' })).toThrow(/has no adapter/);
        } finally {
            OAuthProviderFactory.reset();
            config.OAUTH = original;
        }
    });
});

describe('the adapters (with a fetch double, never the real providers)', () => {
    const key = newRsaKey('a1');
    const settings = (name: string, extra: Record<string, any> = {}) => resolveOAuthProvider(normalizeOAuthConfig({
        ENABLED: true, PROVIDERS: { [name.toUpperCase()]: {
            ENABLED: true, CLIENT_ID: 'client-1', CLIENT_SECRET: 'secret-1', REDIRECT_URI: `https://api.example.com/auth/oauth/${name}/callback`,
            ISSUER: 'https://idp.test', AUTHORIZATION_URL: 'https://idp.test/authorize', TOKEN_URL: 'https://idp.test/token', JWKS_URL: JWKS_URL,
            API_URL: 'https://api.github.test', ...extra,
        } },
    }), name);

    it('Google: the authorization URL has state, nonce, PKCE and the account chooser', () => {
        const url = new URL(new GoogleProvider(settings('google'), new JwksCache()).authorizationUrl({ state: 's', nonce: 'n', codeChallenge: 'c' }));
        expect(Object.fromEntries(url.searchParams)).toEqual({
            response_type: 'code', client_id: 'client-1', redirect_uri: 'https://api.example.com/auth/oauth/google/callback',
            scope: 'openid email profile', state: 's', nonce: 'n', code_challenge: 'c', code_challenge_method: 'S256', prompt: 'select_account',
        });
        const withoutPkce = new URL(new LinkedInProvider(settings('linkedin'), new JwksCache()).authorizationUrl({ state: 's', nonce: 'n', codeChallenge: null }));
        expect(withoutPkce.searchParams.has('code_challenge')).toBe(false);
    });

    it('OpenID Connect: exchanges the code with the verifier and reads the verified claims', async () => {
        const token = signJwt(key, { iss: 'https://idp.test', aud: 'client-1', sub: 'p-1', nonce: 'n-1', exp: Math.floor(Date.now() / 1000) + 300,
                                     email: 'Ana@Example.com', email_verified: 'true', given_name: 'Ana', family_name: 'Ejemplo' });
        const double = fakeFetch({ 'https://idp.test/token': () => ({ body: { access_token: 'at', id_token: token } }), [JWKS_URL]: () => ({ body: { keys: [key.jwk] } }) });
        const provider = new LinkedInProvider(settings('linkedin'), new JwksCache(() => 60, () => 1000, double.impl), double.impl);
        const profile = await provider.exchangeCode({ code: 'code-1', codeVerifier: 'verifier-1', nonce: 'n-1' });
        expect(profile).toEqual({ provider: 'linkedin', subject: 'p-1', email: 'ana@example.com', emailVerified: true, firstName: 'Ana', lastName: 'Ejemplo' });
        const sent = new URLSearchParams(String(double.calls[0].init?.body));
        expect(Object.fromEntries(sent)).toEqual({ grant_type: 'authorization_code', code: 'code-1', redirect_uri: 'https://api.example.com/auth/oauth/linkedin/callback',
                                                   client_id: 'client-1', client_secret: 'secret-1', code_verifier: 'verifier-1' });

        const noIdToken = fakeFetch({ 'https://idp.test/token': () => ({ body: { access_token: 'at' } }) });
        await expect(new GoogleProvider(settings('google'), new JwksCache(), noIdToken.impl).exchangeCode({ code: 'c', codeVerifier: null, nonce: 'n' }))
            .rejects.toThrow(/without an id_token/);
    });

    it('OpenID Connect: an email without email_verified is not verified', async () => {
        const token = signJwt(key, { iss: 'https://idp.test', aud: 'client-1', sub: 'p-2', nonce: 'n', exp: Math.floor(Date.now() / 1000) + 300, email: 'x@example.com', name: 'Solo' });
        const double = fakeFetch({ 'https://idp.test/token': () => ({ body: { id_token: token } }), [JWKS_URL]: () => ({ body: { keys: [key.jwk] } }) });
        const profile = await new GoogleProvider(settings('google'), new JwksCache(() => 60, () => 1000, double.impl), double.impl).exchangeCode({ code: 'c', codeVerifier: null, nonce: 'n' });
        expect(profile).toEqual(expect.objectContaining({ emailVerified: false, firstName: 'Solo', lastName: '' }));
    });

    it('GitHub: the token, /user and /user/emails; only a verified email is believed', async () => {
        const github = settings('github');
        expect(new URL(new GitHubProvider(github).authorizationUrl({ state: 's', nonce: 'n', codeChallenge: 'c' })).searchParams.get('code_challenge')).toBe('c');
        const double = fakeFetch({
            'https://idp.test/token': () => ({ body: { access_token: 'gh-token' } }),
            'https://api.github.test/user/emails': () => ({ body: [
                { email: 'public@example.com', primary: false, verified: false },
                { email: 'Main@Example.com', primary: true, verified: true },
            ] }),
            'https://api.github.test/user': () => ({ body: { id: 42, login: 'ana-e', name: 'Ana María Ejemplo', email: 'public@example.com' } }),
        });
        const profile = await new GitHubProvider(github, double.impl).exchangeCode({ code: 'c', codeVerifier: 'v', nonce: 'unused' });
        expect(profile).toEqual({ provider: 'github', subject: '42', email: 'main@example.com', emailVerified: true, firstName: 'Ana', lastName: 'María Ejemplo' });
        const apiCall = double.calls.find(call => call.url.endsWith('/user'));
        expect((apiCall?.init?.headers as any)['User-Agent']).toBe('Tenshi-Backend');

        const unverified = fakeFetch({
            'https://idp.test/token': () => ({ body: { access_token: 'gh-token' } }),
            'https://api.github.test/user/emails': () => ({ status: 403, body: { message: 'no scope' } }),
            'https://api.github.test/user': () => ({ body: { id: 7, login: 'solo', email: 'public@example.com' } }),
        });
        expect(await new GitHubProvider(github, unverified.impl).exchangeCode({ code: 'c', codeVerifier: null, nonce: '' }))
            .toEqual(expect.objectContaining({ subject: '7', email: null, emailVerified: false, firstName: 'solo' }));

        const badCode = fakeFetch({ 'https://idp.test/token': () => ({ body: { error: 'bad_verification_code' } }) });
        await expect(new GitHubProvider(github, badCode.impl).exchangeCode({ code: 'c', codeVerifier: null, nonce: '' })).rejects.toThrow(/error=bad_verification_code/);
        const noId = fakeFetch({ 'https://idp.test/token': () => ({ body: { access_token: 't' } }), 'https://api.github.test/user': () => ({ body: { login: 'x' } }) });
        await expect(new GitHubProvider(github, noId.impl).exchangeCode({ code: 'c', codeVerifier: null, nonce: '' })).rejects.toThrow(/without an id/);
    });
});

describe('the registry of login providers (registerOAuthProvider)', () => {
    const modules = ConfigManager.getInstance().getConfig().MODULES;
    const wasOn = modules.oauth;
    const fake = new FakeOAuthServer();
    const acme = () => ({
        name: 'acme-id', kind: 'oidc', label: 'Acme ID', issuers: ['https://id.acme.example'],
        authorizationUrl: 'https://id.acme.example/authorize', tokenUrl: 'https://id.acme.example/token', jwksUrl: 'https://id.acme.example/jwks',
        scopes: ['openid', 'email'],
        create: (settings: any, dependencies: any) => new OidcProvider(settings, dependencies.keys, dependencies.fetchImpl),
    });
    beforeAll(async () => { await fake.start(); modules.oauth = true; });
    afterAll(async () => { await fake.stop(); modules.oauth = wasOn; });
    afterEach(() => { unregisterOAuthProvider('acme-id'); OAuthProviderFactory.reset(); });

    it('has Google, GitHub and LinkedIn from the start, with their kind and label', () => {
        expect(registeredOAuthProviders()).toEqual(expect.arrayContaining(['google', 'github', 'linkedin']));
        expect(getOAuthProviderDefinition('GitHub')).toEqual(expect.objectContaining({ kind: 'oauth2', label: 'GitHub', apiUrl: 'https://api.github.com' }));
        expect(getOAuthProviderDefinition('google')?.kind).toBe('oidc');
        expect(getOAuthProviderDefinition('myspace')).toBeUndefined();
    });

    it('refuses a bad name, a reserved name (every route of /auth/oauth) and a name that is registered twice', () => {
        for (const bad of ['', 'A', 'Acme', '-acme', 'a', 'has space', 'x'.repeat(31), '../up']) {
            expect(() => registerOAuthProvider({ ...acme(), name: bad })).toThrow(/is not valid/);
        }
        expect(RESERVED_OAUTH_PROVIDER_NAMES).toEqual(expect.arrayContaining(['identities', 'exchange', 'link', 'start', 'callback', 'confirm']));
        for (const reserved of RESERVED_OAUTH_PROVIDER_NAMES) {
            expect(() => registerOAuthProvider({ ...acme(), name: reserved })).toThrow(/is reserved/);
        }
        expect(() => registerOAuthProvider({ ...acme(), name: 'google' })).toThrow(/already registered/);
        registerOAuthProvider(acme());
        expect(() => registerOAuthProvider(acme())).toThrow(/already registered/);
        expect(() => registerOAuthProvider({ ...acme(), name: 'acme_id' })).toThrow(/share OAUTH.PROVIDERS.ACME_ID/);
        expect(() => registerOAuthProvider({ ...acme(), name: 'other', create: undefined as any })).toThrow(/needs a create/);
        expect(() => registerOAuthProvider({ ...acme(), name: 'other', kind: '' })).toThrow(/needs a kind/);
    });

    it('a provider the project registers works with its OAUTH.PROVIDERS.<NAME> settings and TENSHI_OAUTH_<NAME>_* variables, with no change to the core', async () => {
        const redirect = 'https://api.example.com/auth/oauth/acme-id/callback';
        // Not registered yet: unknown
        expect(() => resolveOAuthProvider(normalizeOAuthConfig({ PROVIDERS: { ACME_ID: { ENABLED: true } } }), 'acme-id')).toThrow(expect.objectContaining({ code: 'unknown_provider' }));
        registerOAuthProvider(acme());

        // The name has a hyphen: its key is ACME_ID, also as a variable of the environment
        const raw: any = { OAUTH: { PROVIDERS: { ACME_ID: { ENABLED: true } } } };
        const applied = applyEnvOverrides(raw, { TENSHI_OAUTH_ACME_ID_CLIENT_ID: 'acme-client', TENSHI_OAUTH_ACME_ID_CLIENT_SECRET: 'acme-secret', TENSHI_OAUTH_ACME_ID_REDIRECT_URI: redirect } as any);
        expect(applied).toEqual(['TENSHI_OAUTH_ACME_ID_CLIENT_ID', 'TENSHI_OAUTH_ACME_ID_CLIENT_SECRET', 'TENSHI_OAUTH_ACME_ID_REDIRECT_URI']);
        const oauth = normalizeOAuthConfig(raw.OAUTH);
        expect(providerSettings(oauth, 'acme-id')?.CLIENT_ID).toBe('acme-client');
        expect(resolveOAuthProvider(oauth, 'ACME-ID')).toEqual(expect.objectContaining({
            name: 'acme-id', kind: 'oidc', scopes: ['openid', 'email'], issuers: ['https://id.acme.example'], tokenUrl: 'https://id.acme.example/token', jwksUrl: 'https://id.acme.example/jwks', apiUrl: '',
        }));
        expect(configuredOAuthProviders(oauth)).toEqual(['acme-id']);
        expect(OAuthProviderFactory.create(resolveOAuthProvider(oauth, 'acme-id'))).toBeInstanceOf(OidcProvider);
        unregisterOAuthProvider('acme-id');
        expect(configuredOAuthProviders(oauth)).toEqual([]);
    });

    it('a registered OpenID Connect provider logs a person in from end to end against the fake provider', async () => {
        registerOAuthProvider({ ...acme(), trustsEmail: profile => profile.email !== null });
        const config = ConfigManager.getInstance().getConfig();
        const original = config.OAUTH;
        config.OAUTH = normalizeOAuthConfig({ PROVIDERS: { 'ACME_ID': {
            ...fake.providerSettings('google', 'https://api.example.com/auth/oauth/acme-id/callback'), ENABLED: true,
        } } });
        try {
            const provider = OAuthProviderFactory.forName('acme-id');
            expect(provider).toBeInstanceOf(OidcProvider);
            expect(provider.name).toBe('acme-id');
            const url = provider.authorizationUrl({ state: 's-1', nonce: 'n-1', codeChallenge: null });
            expect(url.startsWith(fake.baseUrl + '/authorize')).toBe(true);
            const approved = fake.approve(url, { subject: 'acme-person-1', email: 'Ana@Example.com', emailVerified: false, firstName: 'Ana', lastName: 'Acme' });
            const profile = await provider.exchangeCode({ code: approved.code, codeVerifier: null, nonce: 'n-1' });
            expect(profile).toEqual({ provider: 'acme-id', subject: 'acme-person-1', email: 'ana@example.com', emailVerified: false, firstName: 'Ana', lastName: 'Acme' });
            // The adapter says false; the definition of the provider decides what it trusts
            expect(getOAuthProviderDefinition('acme-id')!.trustsEmail!(profile)).toBe(true);
        } finally {
            config.OAUTH = original;
        }
    });
});
