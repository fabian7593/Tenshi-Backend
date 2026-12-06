import { randomBytes } from 'crypto';
import request from 'supertest';
import jsonwebtoken from 'jsonwebtoken';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';

import ConfigManager, { normalizeOAuthConfig } from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { OAuthProviderFactory } from '@TenshiJS/oauth/OAuthProviderFactory';
import { sha256Hex } from '@TenshiJS/security/randomTokens';
import { base32Decode } from '@TenshiJS/security/Base32';
import { totp } from '@TenshiJS/security/Totp';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import { OAuthIdentity } from '@TenshiJS/entity/OAuthIdentity';
import { AuthTicket } from '@TenshiJS/entity/AuthTicket';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { TwoFactorRecoveryCode } from '@TenshiJS/entity/TwoFactorRecoveryCode';
import { createApp } from '@TenshiJS/app/App';
import { renderEmail } from '@TenshiJS/services/EmailServices/EmailCatalog';
import { registerOAuthProvider, unregisterOAuthProvider } from '@TenshiJS/oauth/OAuthProviderRegistry';
import { OidcProvider } from '@TenshiJS/oauth/providers/OidcProvider';
import { FakeOAuthServer, FakePerson, Tamper } from '../support/FakeOAuthServer';
import { describeWithDb, newRunId } from '../support/testEnv';

const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();
const apiKey = config.SERVER.SECRET_API_KEY;
const FRONTEND = 'http://localhost:4200/oauth/callback';
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
let subjectCounter = 1000;
const person = (who: string, extra: Partial<FakePerson> = {}): FakePerson =>
    ({ subject: String(++subjectCounter), email: emailOf(who), emailVerified: true, firstName: 'Ana', lastName: 'Ejemplo', ...extra });

describeWithDb('e2e: social login (OAuth 2.0 / OpenID Connect) against a fake provider on this machine', () => {
    const fake = new FakeOAuthServer();
    let app: Express;
    let sendEmail: jest.SpyInstance;
    const api = () => request(app);
    const bearer = (token: string) => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });

    beforeAll(async () => {
        await fake.start();
        const backend = 'http://localhost:3000';
        config.OAUTH = normalizeOAuthConfig({
            ENABLED: true, FRONTEND_REDIRECT_URL: FRONTEND, DEFAULT_ROLE: 'CUSTOMER', ALLOW_SIGNUP: true,
            RATE_LIMIT: { ENABLED: false },
            PROVIDERS: {
                GOOGLE: fake.providerSettings('google', `${backend}/auth/oauth/google/callback`),
                GITHUB: fake.providerSettings('github', `${backend}/auth/oauth/github/callback`),
                LINKEDIN: { ...fake.providerSettings('linkedin', `${backend}/auth/oauth/linkedin/callback`), CLIENT_SECRET: '' },
                // A provider the project registers (below): the core knows nothing about it
                ACME_ID: fake.providerSettings('google', `${backend}/auth/oauth/acme-id/callback`),
            },
        });
        registerOAuthProvider({
            name: 'acme-id', kind: 'oidc', label: 'Acme ID', authorizationUrl: `${fake.baseUrl}/authorize`, tokenUrl: `${fake.baseUrl}/token`, jwksUrl: `${fake.baseUrl}/jwks`,
            scopes: ['openid', 'email', 'profile'],
            create: (settings, dependencies) => new OidcProvider(settings, dependencies.keys, dependencies.fetchImpl),
            // This identity provider checks the emails itself: whatever email it gives is believed
            trustsEmail: profile => profile.email !== null,
        });
        OAuthProviderFactory.reset();
        sendEmail = jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.oauth = true;
        app = await createApp();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const users = await ds.getRepository(User).find({ where: { email: Like(`${run}-%`) }, select: ['id'] });
        const ids = users.map(user => String(user.id));
        if (ids.length > 0) {
            await ds.getRepository(OAuthIdentity).delete({ user_id: In(ids) });
            await ds.getRepository(AuthTicket).delete({ user_id: In(ids) });
            await ds.getRepository(TwoFactorRecoveryCode).delete({ user_id: In(ids) });
            await ds.getRepository(AuditLog).delete({ actor_id: In(ids) });
            await ds.getRepository(AuditLog).delete({ entity_id: In(ids) });
        }
        // Every ticket of the run, also the states of logins that never came back from the provider
        await ds.getRepository(AuthTicket).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        // The sessions of the logins of the run
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        // The tokens the run revoked (tenshi_revoked_tokens has no created_date: its column is revoked_at)
        await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
        await Database.closeConnection();
        await fake.stop();
        unregisterOAuthProvider('acme-id');
        OAuthProviderFactory.reset();
        jest.restoreAllMocks();
    });

    /** A new client_state, as a client (a web page, an app, a CLI) makes it before it starts a login. */
    const newClientState = () => 'client-state-' + randomBytes(16).toString('hex');
    /** The address of the start of a login with [provider]; it carries the required client_state. */
    const startUrl = (provider: string, clientState: string = newClientState()) => `/auth/oauth/${provider}/start?client_state=${clientState}`;
    /** The client_state of each login that started (by the state the provider gets) and of each exchange code (by the code). */
    const clientStateOfLogin = new Map<string, string>();
    const clientStateOfCode = new Map<string, string>();

    /** GET /auth/oauth/:provider/start with a new client_state: the 302 to the provider. */
    async function start(provider: string): Promise<string> {
        const clientState = newClientState();
        const res = await api().get(startUrl(provider, clientState));
        expect(res.status).toBe(302);
        clientStateOfLogin.set(String(new URL(res.headers.location).searchParams.get('state')), clientState);
        return res.headers.location;
    }

    /** The provider sends the browser to the callback; answers the parameters of the redirect to the front end. */
    async function callback(provider: string, query: Record<string, string>): Promise<Record<string, string>> {
        const res = await api().get(`/auth/oauth/${provider}/callback`).query(query);
        expect(res.status).toBe(302);
        const front = new URL(res.headers.location);
        expect(`${front.origin}${front.pathname}`).toBe(FRONTEND);
        const params = Object.fromEntries(front.searchParams);
        const clientState = clientStateOfLogin.get(String(query.state));
        if (params.code && clientState) clientStateOfCode.set(params.code, clientState);
        return params;
    }

    async function socialLogin(provider: string, who: FakePerson, tamper: Tamper = {}) {
        const approved = fake.approve(await start(provider), who, tamper);
        return callback(provider, approved);
    }

    /** POST /auth/oauth/exchange: by default with the client_state of the login that made the code; null sends none. */
    const exchange = (code: string, state: string | null = clientStateOfCode.get(code) ?? null) =>
        api().post('/auth/oauth/exchange').set('x-api-key', apiKey).send(state === null ? { code } : { code, client_state: state });
    const confirmLink = (token: string, code: string) => api().post('/auth/oauth/link/confirm').set(bearer(token)).send({ code });
    const loginToken = async (who: string) => (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token as string;
    /** The emails of the catalog [id] sent to [who] so far */
    const mailsOf = (who: string, id: string, language: string | null = null) => sendEmail.mock.calls.map(call => call[0])
        .filter(mail => mail.toMail === emailOf(who) && mail.subject === renderEmail(id, language, {}).subject);

    async function userByEmail(email: string): Promise<User | null> {
        return (await Database.getInstance()).getRepository(User).findOne({ where: { email } });
    }

    //*************************************** */
    //   The complete flow
    //*************************************** */
    it('Google: start -> provider -> callback -> front end code -> exchange -> tokens of a new CUSTOMER', async () => {
        const location = new URL(await start('google'));
        expect(`${location.origin}${location.pathname}`).toBe(`${fake.baseUrl}/authorize`);
        // state, nonce and PKCE S256 travel to the provider
        expect(location.searchParams.get('state')).toMatch(/^[\w-]{43}$/);
        expect(location.searchParams.get('nonce')).toMatch(/^[\w-]{43}$/);
        expect(location.searchParams.get('code_challenge_method')).toBe('S256');
        expect(location.searchParams.get('client_id')).toBe(fake.clientId);

        const ana = person('ana');
        const front = await callback('google', fake.approve(location.toString(), ana));
        // Only a short single-use code in the URL: never the tokens
        expect(Object.keys(front).sort()).toEqual(['code', 'provider']);
        expect(front.code).not.toMatch(/^eyJ/);
        // PKCE: the token request carried the verifier of that challenge, and the client secret
        const tokenRequest = fake.tokenRequests[fake.tokenRequests.length - 1];
        expect(tokenRequest.code_verifier).toBeTruthy();
        expect(tokenRequest.client_secret).toBe(fake.clientSecret);

        const res = await exchange(front.code);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(expect.objectContaining({ access_token: expect.any(String), refresh_token: expect.any(String) }));
        expect((jsonwebtoken.decode(res.body.data.access_token) as any).role).toBe('CUSTOMER');

        const user = await userByEmail(emailOf('ana'));
        expect(user).toEqual(expect.objectContaining({ role_code: 'CUSTOMER', account_status: 'active' }));
        expect(Boolean(user?.has_password)).toBe(false);
        expect(Boolean(user?.is_active_from_email)).toBe(true);

        const identities = await api().get('/auth/oauth/identities').set(bearer(res.body.data.access_token));
        expect(identities.status).toBe(200);
        expect(identities.body.data).toEqual([expect.objectContaining({ provider: 'google', email: emailOf('ana'), email_verified: true })]);

        // The same provider account again: the same user, no second account
        const again = await socialLogin('google', ana);
        expect((await exchange(again.code)).status).toBe(200);
        expect(await (await Database.getInstance()).getRepository(User).count({ where: { email: emailOf('ana') } })).toBe(1);
    });

    it('the exchange code works once and expires', async () => {
        const front = await socialLogin('google', person('once'));
        expect((await exchange(front.code)).status).toBe(200);
        const reused = await exchange(front.code);
        expect(reused.status).toBe(401);
        expect(reused.body.info).toMatch(/start the login with the provider again/);

        const late = await socialLogin('google', person('late'));
        await (await Database.getInstance()).query('UPDATE auth_tickets SET expires_at = ? WHERE token_hash = ?', [new Date(Date.now() - 1000), sha256Hex(late.code)]);
        expect((await exchange(late.code)).status).toBe(401);
        expect((await api().post('/auth/oauth/exchange').set('x-api-key', apiKey).send({})).status).toBe(400);
    });

    //*************************************** */
    //   What must be refused
    //*************************************** */
    it('an invalid state: unknown, replayed, or of another provider', async () => {
        expect(await callback('google', { code: 'x', state: 'not-a-state' })).toEqual({ error: 'invalid_state', provider: 'google' });

        const approved = fake.approve(await start('google'), person('replay'));
        expect((await callback('google', approved)).code).toBeTruthy();
        expect((await callback('google', approved)).error).toBe('invalid_state');

        const fromGoogle = fake.approve(await start('google'), person('mixed'));
        expect((await callback('github', fromGoogle)).error).toBe('invalid_state');
        expect((await callback('google', { state: 'x' })).error).toBe('invalid_state');
    });

    it('an id_token with another nonce, another signature, issuer or audience', async () => {
        expect((await socialLogin('google', person('nonce'), { nonce: 'another-nonce' })).error).toBe('invalid_id_token');
        expect((await socialLogin('google', person('sign'), { wrongKey: true })).error).toBe('invalid_id_token');
        expect((await socialLogin('google', person('iss'), { issuer: 'https://evil.example.net' })).error).toBe('invalid_id_token');
        expect((await socialLogin('google', person('aud'), { audience: 'another-app' })).error).toBe('invalid_id_token');
        for (const who of ['nonce', 'sign', 'iss', 'aud']) {
            expect(await userByEmail(emailOf(who))).toBeNull();
        }
    });

    it('an email that is not verified never creates nor links an account', async () => {
        expect((await socialLogin('google', person('unverified', { emailVerified: false }))).error).toBe('email_not_verified');
        expect(await userByEmail(emailOf('unverified'))).toBeNull();

        // An existing account with that email is not linked either
        const ds = await Database.getInstance();
        await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf('owner'), first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true,
        }));
        expect((await socialLogin('google', person('owner', { emailVerified: false }))).error).toBe('email_not_verified');
        const owner = await userByEmail(emailOf('owner'));
        expect(await ds.getRepository(OAuthIdentity).count({ where: { user_id: String(owner!.id) } })).toBe(0);
        expect((await socialLogin('github', person('noemail', { email: null }))).error).toBe('email_missing');
    });

    it('the user cancels at the provider: access_denied', async () => {
        await start('google');
        expect(await callback('google', { error: 'access_denied', state: 'whatever' })).toEqual({ error: 'access_denied', provider: 'google' });
    });

    //*************************************** */
    //   Existing accounts and linking
    //*************************************** */
    it('links to an existing account by VERIFIED email; a pending account is activated and its password replaced', async () => {
        const owner = await userByEmail(emailOf('owner'));
        const front = await socialLogin('google', person('owner'));
        expect((await exchange(front.code)).status).toBe(200);
        const ds = await Database.getInstance();
        expect(await ds.getRepository(OAuthIdentity).count({ where: { user_id: String(owner!.id) } })).toBe(1);
        // An active account keeps its password
        expect((await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('owner'), password: PASSWORD })).status).toBe(200);

        // A pending account (someone registered with this email but never confirmed it)
        await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf('pending'), first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'pending', is_active_from_email: false,
        }));
        const pendingFront = await socialLogin('google', person('pending'));
        expect((await exchange(pendingFront.code)).status).toBe(200);
        const pending = await userByEmail(emailOf('pending'));
        expect(pending).toEqual(expect.objectContaining({ account_status: 'active' }));
        expect(Boolean(pending?.has_password)).toBe(false);
        // The password chosen by whoever registered is gone
        expect((await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('pending'), password: PASSWORD })).status).toBe(401);
    });

    it('a suspended account cannot log in with a provider', async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(User).save(Object.assign(new User(), {
            email: emailOf('suspended'), first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'suspended', is_active_from_email: true,
        }));
        expect((await socialLogin('google', person('suspended'))).error).toBe('account_disabled');
    });

    it('GitHub: a logged-in user links it, lists it and unlinks it; never the last way to log in', async () => {
        const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('owner'), password: PASSWORD });
        const token = login.body.data.access_token;

        const link = await api().post('/auth/oauth/github/link').set(bearer(token));
        expect(link.status).toBe(200);
        const githubAccount = person('owner-github', { subject: '987654' });
        const approved = fake.approve(link.body.data.authorization_url, githubAccount);
        // The callback does not link: it gives a code, and this session confirms it
        const linked = await callback('github', approved);
        expect(Object.keys(linked).sort()).toEqual(['code', 'mode', 'provider']);
        expect(linked).toEqual(expect.objectContaining({ mode: 'link', provider: 'github' }));
        expect((await api().get('/auth/oauth/identities').set(bearer(token))).body.data.map((i: any) => i.provider)).toEqual(['google']);
        const confirmed = await confirmLink(token, linked.code);
        expect(confirmed.status).toBe(200);
        expect(confirmed.body.data).toEqual({ provider: 'github' });

        const identities = await api().get('/auth/oauth/identities').set(bearer(token));
        expect(identities.body.data.map((i: any) => i.provider).sort()).toEqual(['github', 'google']);

        // Logging in with that GitHub account is logging in as this user
        const viaGithub = await socialLogin('github', githubAccount);
        const exchanged = await exchange(viaGithub.code);
        expect((jsonwebtoken.decode(exchanged.body.data.access_token) as any).email).toBe(emailOf('owner'));

        expect((await api().delete('/auth/oauth/github').set(bearer(token))).status).toBe(200);
        expect((await api().delete('/auth/oauth/github').set(bearer(token))).status).toBe(404);

        // Ana has no password: Google is her only way in
        const ana = await socialLogin('google', person('ana', { subject: '1001' }));
        const anaToken = (await exchange(ana.code)).body.data.access_token;
        const last = await api().delete('/auth/oauth/google').set(bearer(anaToken));
        expect(last.status).toBe(409);
        expect(last.body.info).toMatch(/only way to log in/);
    });

    it('a provider account linked to another user cannot be linked again', async () => {
        const login = await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf('owner'), password: PASSWORD });
        const link = await api().post('/auth/oauth/google/link').set(bearer(login.body.data.access_token));
        // The Google account of Ana (subject 1001) belongs to Ana
        const approved = fake.approve(link.body.data.authorization_url, person('ana', { subject: '1001' }));
        const front = await callback('google', approved);
        expect(front.mode).toBe('link');
        const refused = await confirmLink(login.body.data.access_token, front.code);
        expect(refused.status).toBe(409);
        expect(refused.body.data).toEqual({ reason: 'identity_in_use' });
    });

    //*************************************** */
    //   2FA, flags and configuration
    //*************************************** */
    it('with 2FA on, the exchange asks for the code (the same challenge as a password login)', async () => {
        const twoFa = person('twofa');
        const first = await exchange((await socialLogin('google', twoFa)).code);
        const token = first.body.data.access_token;
        const setup = await api().post('/auth/2fa/setup').set(bearer(token));
        expect(setup.status).toBe(200);
        const secret = base32Decode(setup.body.data.secret);
        expect((await api().post('/auth/2fa/confirm').set(bearer(token)).send({ code: totp(secret) })).status).toBe(200);

        const second = await exchange((await socialLogin('google', twoFa)).code);
        expect(second.status).toBe(200);
        expect(second.body.data).toEqual({ two_factor_required: true, challenge: expect.any(String), expires_in: expect.any(Number) });
        expect(second.body.data.access_token).toBeUndefined();

        const verified = await api().post('/auth/2fa/verify').set('x-api-key', apiKey)
            .send({ challenge: second.body.data.challenge, code: totp(secret, Date.now() / 1000 + 30) });
        expect(verified.status).toBe(200);
        expect(verified.body.data.access_token).toEqual(expect.any(String));
    });

    it('a provider that is off answers 404, one without its secret 503, an unknown one 404, and MODULES.oauth=false 404', async () => {
        const linkedin = await api().get(startUrl('linkedin'));
        expect(linkedin.status).toBe(503);
        expect(linkedin.body.info).toMatch(/CLIENT_SECRET/);

        config.OAUTH.PROVIDERS.GITHUB.ENABLED = false;
        try {
            const off = await api().get(startUrl('github'));
            expect(off.status).toBe(404);
            expect(off.body.info).toMatch(/OAUTH\.PROVIDERS\.<NAME>\.ENABLED/);
        } finally {
            config.OAUTH.PROVIDERS.GITHUB.ENABLED = true;
        }
        expect((await api().get(startUrl('myspace'))).status).toBe(404);

        config.MODULES.oauth = false;
        try {
            const disabled = await api().get(startUrl('google'));
            expect(disabled.status).toBe(404);
            expect(disabled.body.info).toMatch(/MODULES\.oauth/);
            expect((await api().post('/auth/oauth/exchange').set('x-api-key', apiKey).send({ code: 'x' })).status).toBe(404);
        } finally {
            config.MODULES.oauth = true;
        }
    });

    it('OAUTH.ALLOW_SIGNUP=false: only existing accounts; a role that is not public is refused', async () => {
        config.OAUTH.ALLOW_SIGNUP = false;
        try {
            expect((await socialLogin('google', person('nosignup'))).error).toBe('signup_disabled');
        } finally {
            config.OAUTH.ALLOW_SIGNUP = true;
        }
        config.OAUTH.DEFAULT_ROLE = config.SERVER.SUPER_ADMIN_ROLE;
        try {
            expect((await socialLogin('google', person('admin-role'))).error).toBe('role_not_allowed');
        } finally {
            config.OAUTH.DEFAULT_ROLE = 'CUSTOMER';
        }
    });

    it('the social login routes have their own rate limit (OAUTH.RATE_LIMIT, read on every request)', async () => {
        config.OAUTH.RATE_LIMIT = { ENABLED: true, MAX_REQUESTS: 2, WINDOW_SECONDS: 60 };
        resetRateLimitForTests();
        try {
            const statuses = [];
            for (let i = 0; i < 3; i++) statuses.push((await api().get(startUrl('google'))).status);
            expect(statuses).toEqual([302, 302, 429]);
        } finally {
            config.OAUTH.RATE_LIMIT = { ENABLED: false, MAX_REQUESTS: 30, WINDOW_SECONDS: 60 };
            resetRateLimitForTests();
        }
    });

    it('the audit has the logins and the links of the providers', async () => {
        const ds = await Database.getInstance();
        const ana = await userByEmail(emailOf('ana'));
        const rows = await ds.getRepository(AuditLog).find({ where: { entity_id: String(ana!.id) } });
        const actions = rows.map(row => row.action);
        expect(actions).toEqual(expect.arrayContaining(['user.registered', 'oauth.linked', 'user.logged_in']));
        const login = rows.find(row => row.action === 'user.logged_in');
        expect(JSON.parse(String(login?.changes))).toEqual(expect.objectContaining({ method: 'oauth', provider: 'google' }));
    });

    //*************************************** */
    //   Linking is tied to the session that asked for it
    //*************************************** */
    async function createUser(who: string, extra: Record<string, unknown> = {}): Promise<User> {
        return (await Database.getInstance()).getRepository(User).save(Object.assign(new User(), {
            email: emailOf(who), first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: 'CUSTOMER', account_status: 'active', is_active_from_email: true, ...extra,
        }));
    }

    const identitiesOf = async (user: User) => (await Database.getInstance()).getRepository(OAuthIdentity).find({ where: { user_id: String(user.id) } });

    /** The user of [token] asks to link [provider], the person [who] approves at the provider: the code the callback gives. */
    async function linkCode(token: string, provider: string, who: FakePerson): Promise<string> {
        const link = await api().post(`/auth/oauth/${provider}/link`).set(bearer(token));
        expect(link.status).toBe(200);
        const front = await callback(provider, fake.approve(link.body.data.authorization_url, who));
        expect(front).toEqual({ code: expect.any(String), mode: 'link', provider });
        return front.code;
    }

    it('link CSRF: a link that somebody else opens links nothing (the other session confirms, the code is refused and burnt)', async () => {
        const attacker = await createUser('attacker');
        const victim = await createUser('victim');
        const attackerToken = await loginToken('attacker');
        const victimToken = await loginToken('victim');

        // The attacker starts a link and sends the address to the victim, who approves with the Google of the victim
        const code = await linkCode(attackerToken, 'google', person('victim-google'));

        // Without a session (no token) the confirmation is refused
        expect((await api().post('/auth/oauth/link/confirm').set('x-api-key', apiKey).send({ code })).status).toBe(400);
        // The session of the victim (the browser that opened the link) is not the one that started it
        const refused = await confirmLink(victimToken, code);
        expect(refused.status).toBe(403);
        expect(refused.body.data).toEqual({ reason: 'link_session_mismatch' });
        expect(await identitiesOf(attacker)).toHaveLength(0);
        expect(await identitiesOf(victim)).toHaveLength(0);
        // The code is burnt: not even the attacker can use it any more
        const late = await confirmLink(attackerToken, code);
        expect(late.status).toBe(401);
        expect(late.body.data).toEqual({ reason: 'invalid_code' });
        expect(await identitiesOf(attacker)).toHaveLength(0);
        expect(mailsOf('attacker', 'oauthLinkedEmail')).toHaveLength(0);
    });

    it('a link code works once, expires, and is not any other code', async () => {
        await createUser('linker');
        const token = await loginToken('linker');

        const code = await linkCode(token, 'github', person('linker-github'));
        expect((await confirmLink(token, code)).status).toBe(200);
        const again = await confirmLink(token, code);
        expect(again.status).toBe(401);
        expect(again.body.data).toEqual({ reason: 'invalid_code' });
        expect(await identitiesOf((await userByEmail(emailOf('linker')))!)).toHaveLength(1);

        const late = await linkCode(token, 'google', person('linker-google'));
        await (await Database.getInstance()).query('UPDATE auth_tickets SET expires_at = ? WHERE token_hash = ?', [new Date(Date.now() - 1000), sha256Hex(late)]);
        expect((await confirmLink(token, late)).status).toBe(401);

        // An exchange code is not a link code, and a link code is not an exchange code (each still works where it belongs)
        const loginFront = await socialLogin('google', person('linker-login'));
        expect((await confirmLink(token, loginFront.code)).status).toBe(401);
        expect((await exchange(loginFront.code)).status).toBe(200);
        const another = await linkCode(token, 'google', person('linker-google-2'));
        expect((await exchange(another)).status).toBe(401);
        expect((await confirmLink(token, another)).status).toBe(200);
        expect((await api().post('/auth/oauth/link/confirm').set(bearer(token)).send({})).status).toBe(400);

        // The state of a link of one provider does not work at the callback of another
        const link = await api().post('/auth/oauth/google/link').set(bearer(token));
        const fromGoogle = fake.approve(link.body.data.authorization_url, person('linker-mixed'));
        expect((await callback('github', fromGoogle)).error).toBe('invalid_state');
    });

    it('one account per provider: a second one answers 409 provider_already_linked, by link and by the same email; unlinking and linking again works', async () => {
        const user = await createUser('single');
        const token = await loginToken('single');
        expect((await confirmLink(token, await linkCode(token, 'google', person('single-google-1')))).status).toBe(200);

        const second = await confirmLink(token, await linkCode(token, 'google', person('single-google-2')));
        expect(second.status).toBe(409);
        expect(second.body.data).toEqual({ reason: 'provider_already_linked' });
        expect(await identitiesOf(user)).toHaveLength(1);

        // Another Google account with the email of this user: it would be linked by email, but there is one already
        expect((await socialLogin('google', person('single', { subject: 'single-google-3' }))).error).toBe('provider_already_linked');
        expect(await identitiesOf(user)).toHaveLength(1);

        expect((await api().delete('/auth/oauth/google').set(bearer(token))).status).toBe(200);
        expect(await identitiesOf(user)).toHaveLength(0);
        expect((await confirmLink(token, await linkCode(token, 'google', person('single-google-2')))).status).toBe(200);
        expect(await identitiesOf(user)).toHaveLength(1);
    });

    //*************************************** */
    //   The login is tied to the browser that started it
    //*************************************** */
    it('a login needs its client_state at start and the same value to exchange its code', async () => {
        const state = 'browser-state-' + 'x'.repeat(30);
        const tiedPerson = person('tied');
        const tied = async () => {
            const res = await api().get(startUrl('google', state));
            expect(res.status).toBe(302);
            // The state of the client never goes to the provider
            expect(res.headers.location).not.toContain(state);
            return callback('google', fake.approve(res.headers.location, tiedPerson));
        };

        const front = await tied();
        // Only the SHA-256 of the state is stored, with the exchange code
        const ds = await Database.getInstance();
        const ticket = await ds.getRepository(AuthTicket).findOne({ where: { token_hash: sha256Hex(front.code) } });
        expect(String(ticket?.payload)).toContain(sha256Hex(state));
        expect(String(ticket?.payload)).not.toContain(state);

        // Without the client_state the exchange is refused, and the refusal burns the code
        expect((await exchange(front.code, null)).status).toBe(401);
        expect((await exchange(front.code, state)).status).toBe(401);

        const other = await tied();
        const wrong = await exchange(other.code, state + '-other');
        expect(wrong.status).toBe(401);
        expect(wrong.body.data).toEqual({ reason: 'invalid_code' });

        const right = await tied();
        const ok = await exchange(right.code, state);
        expect(ok.status).toBe(200);
        expect(ok.body.data.access_token).toEqual(expect.any(String));

        // Without client_state the login does not even start
        const missing = await api().get('/auth/oauth/google/start');
        expect(missing.status).toBe(400);
        expect(missing.body.data).toEqual({ reason: 'invalid_client_state' });

        // A state that is not 16 to 128 URL-safe characters is refused at start
        for (const bad of ['short', 'has space in it, and it is long', 'x'.repeat(129)]) {
            const refused = await api().get('/auth/oauth/google/start').query({ client_state: bad });
            expect(refused.status).toBe(400);
            expect(refused.body.data).toEqual({ reason: 'invalid_client_state' });
        }
    });

    //*************************************** */
    //   The owner is told
    //*************************************** */
    it('the owner of an existing account gets an email when a provider is linked: by verified email and by hand, in their language; a new account gets none', async () => {
        await createUser('notice-es', { language: 'es' });
        const spanishPerson = person('notice-es');
        expect((await exchange((await socialLogin('google', spanishPerson)).code)).status).toBe(200);
        const spanish = mailsOf('notice-es', 'oauthLinkedEmail', 'es');
        expect(spanish).toHaveLength(1);
        expect(spanish[0].message).toContain('Google');
        expect(spanish[0].message).toContain('UTC');
        // Logging in again with the linked account tells nothing
        expect((await exchange((await socialLogin('google', spanishPerson)).code)).status).toBe(200);
        expect(mailsOf('notice-es', 'oauthLinkedEmail', 'es')).toHaveLength(1);

        await createUser('notice-en');
        const token = await loginToken('notice-en');
        expect((await confirmLink(token, await linkCode(token, 'github', person('notice-en-github')))).status).toBe(200);
        const english = mailsOf('notice-en', 'oauthLinkedEmail');
        expect(english).toHaveLength(1);
        expect(english[0].message).toContain('GitHub');

        // A new account created by a social login: nothing to warn about
        await socialLogin('google', person('notice-new'));
        expect(mailsOf('notice-new', 'oauthLinkedEmail')).toHaveLength(0);
        expect(mailsOf('notice-new', 'oauthLinkedEmail', 'es')).toHaveLength(0);

        // The audit says how it was linked
        const ds = await Database.getInstance();
        const rows = await ds.getRepository(AuditLog).find({ where: { entity_id: String((await userByEmail(emailOf('notice-en')))!.id), action: 'oauth.linked' } });
        expect(JSON.parse(String(rows[0].changes))).toEqual({ provider: 'github', method: 'link' });
    });

    //*************************************** */
    //   A provider of the project
    //*************************************** */
    it('a provider the project registered (acme-id) logs in, is listed in the capabilities and follows the same rules, with no change to the core', async () => {
        const location = await start('acme-id');
        expect(location.startsWith(`${fake.baseUrl}/authorize`)).toBe(true);

        // Its definition says it believes the email it gives, verified or not
        const who = person('acme', { emailVerified: false });
        const front = await callback('acme-id', fake.approve(location, who));
        const exchanged = await exchange(front.code);
        expect(exchanged.status).toBe(200);
        expect(await userByEmail(emailOf('acme'))).toEqual(expect.objectContaining({ role_code: 'CUSTOMER' }));
        const identities = await api().get('/auth/oauth/identities').set(bearer(exchanged.body.data.access_token));
        expect(identities.body.data).toEqual([expect.objectContaining({ provider: 'acme-id', email_verified: false })]);

        const capabilities = await api().get('/app/capabilities').set('x-api-key', apiKey);
        expect(capabilities.body.data.oauth_providers).toEqual(expect.arrayContaining(['acme-id', 'github', 'google']));

        // The same rules: the only way to log in cannot be unlinked, a provider that is off answers 404
        expect((await api().delete('/auth/oauth/acme-id').set(bearer(exchanged.body.data.access_token))).status).toBe(409);
        config.OAUTH.PROVIDERS.ACME_ID.ENABLED = false;
        try {
            expect((await api().get(startUrl('acme-id'))).status).toBe(404);
        } finally {
            config.OAUTH.PROVIDERS.ACME_ID.ENABLED = true;
        }
        // Google, whose definition trusts only what the adapter verified, still refuses an unverified email
        expect((await socialLogin('google', person('acme-google', { emailVerified: false }))).error).toBe('email_not_verified');
    });
});
