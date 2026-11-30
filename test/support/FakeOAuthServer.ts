import http from 'http';
import { AddressInfo } from 'net';
import { randomBytes } from 'crypto';
import { newRsaKey, pkceChallenge, signJwt, TestSigningKey } from './oauthTestKeys';

/*
    A fake OAuth 2.0 / OpenID Connect provider on 127.0.0.1, for the e2e tests: Tenshi talks to it
    exactly as it talks to Google, LinkedIn or GitHub (token endpoint, JWKS, GitHub API), and nothing
    leaves this machine. It signs its id_tokens with an RSA key made by the test.

    The browser part (the login page of the provider) is played by the test: approve() reads the
    authorization URL Tenshi made and answers the code the provider would send back.
*/

export interface FakePerson {
    subject: string;
    email: string | null;
    emailVerified: boolean;
    firstName?: string;
    lastName?: string;
}

/** Ways to make the provider misbehave, to test that Tenshi refuses it. */
export interface Tamper {
    /** Sign the id_token with another key (same kid): invalid signature */
    wrongKey?: boolean;
    /** Put another nonce in the id_token */
    nonce?: string;
    /** Another issuer */
    issuer?: string;
    /** Another audience */
    audience?: string;
}

interface Grant {
    kind: 'oidc' | 'github';
    person: FakePerson;
    nonce: string;
    codeChallenge: string | null;
    redirectUri: string;
    clientId: string;
    tamper: Tamper;
}

export class FakeOAuthServer {
    readonly key: TestSigningKey = newRsaKey('fake-key-1');
    private readonly otherKey: TestSigningKey = newRsaKey('fake-key-1');
    readonly clientId = 'fake-client-id';
    /** Made by the test run (never a real secret) */
    readonly clientSecret = `test-secret-${randomBytes(12).toString('hex')}`;
    private readonly grants = new Map<string, Grant>();
    private readonly githubTokens = new Map<string, FakePerson>();
    private server: http.Server | null = null;
    baseUrl = '';
    /** What Tenshi sent to the token endpoints (to check PKCE and the secret were used) */
    readonly tokenRequests: Array<Record<string, string>> = [];

    async start(): Promise<void> {
        this.server = http.createServer((req, res) => { void this.handle(req, res); });
        await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', resolve));
        this.baseUrl = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    }

    async stop(): Promise<void> {
        if (this.server) {
            await new Promise<void>(resolve => this.server!.close(() => resolve()));
            this.server = null;
        }
    }

    /** The settings of OAUTH.PROVIDERS.<NAME> that point to this server. */
    providerSettings(name: 'google' | 'linkedin' | 'github', redirectUri: string): Record<string, unknown> {
        const common = { ENABLED: true, CLIENT_ID: this.clientId, CLIENT_SECRET: this.clientSecret, REDIRECT_URI: redirectUri };
        if (name === 'github') {
            return { ...common, AUTHORIZATION_URL: `${this.baseUrl}/github/authorize`, TOKEN_URL: `${this.baseUrl}/github/token`, API_URL: `${this.baseUrl}/github/api` };
        }
        return { ...common, ISSUER: this.baseUrl, AUTHORIZATION_URL: `${this.baseUrl}/authorize`, TOKEN_URL: `${this.baseUrl}/token`, JWKS_URL: `${this.baseUrl}/jwks` };
    }

    /**
     * The user approves the login at the provider: reads [authorizationUrl] (made by Tenshi) and
     * answers the code and state the provider sends back to the callback.
     */
    approve(authorizationUrl: string, person: FakePerson, tamper: Tamper = {}): { code: string; state: string } {
        const url = new URL(authorizationUrl);
        const code = `code-${randomBytes(12).toString('hex')}`;
        this.grants.set(code, {
            kind: url.pathname.startsWith('/github') ? 'github' : 'oidc',
            person,
            nonce: url.searchParams.get('nonce') ?? '',
            codeChallenge: url.searchParams.get('code_challenge'),
            redirectUri: url.searchParams.get('redirect_uri') ?? '',
            clientId: url.searchParams.get('client_id') ?? '',
            tamper,
        });
        return { code, state: url.searchParams.get('state') ?? '' };
    }

    private async body(req: http.IncomingMessage): Promise<Record<string, string>> {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
    }

    private json(res: http.ServerResponse, status: number, body: unknown): void {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
    }

    /** A code works once, for the client and redirect URI it was made for, with the right PKCE verifier. */
    private takeGrant(fields: Record<string, string>): Grant | string {
        this.tokenRequests.push(fields);
        const grant = this.grants.get(fields.code);
        this.grants.delete(fields.code);
        if (!grant) return 'invalid_grant';
        if (fields.client_id !== this.clientId || fields.client_secret !== this.clientSecret) return 'invalid_client';
        if (fields.redirect_uri !== grant.redirectUri) return 'invalid_grant';
        if (grant.codeChallenge && pkceChallenge(fields.code_verifier ?? '') !== grant.codeChallenge) return 'invalid_grant';
        return grant;
    }

    private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        const url = new URL(req.url ?? '/', this.baseUrl);

        if (req.method === 'GET' && url.pathname === '/jwks') {
            return this.json(res, 200, { keys: [this.key.jwk] });
        }

        if (req.method === 'POST' && url.pathname === '/token') {
            const grant = this.takeGrant(await this.body(req));
            if (typeof grant === 'string') return this.json(res, 400, { error: grant });
            const now = Math.floor(Date.now() / 1000);
            const idToken = signJwt(grant.tamper.wrongKey ? this.otherKey : this.key, {
                iss: grant.tamper.issuer ?? this.baseUrl, aud: grant.tamper.audience ?? grant.clientId, sub: grant.person.subject,
                nonce: grant.tamper.nonce ?? grant.nonce, iat: now, exp: now + 300,
                email: grant.person.email ?? undefined, email_verified: grant.person.emailVerified,
                given_name: grant.person.firstName, family_name: grant.person.lastName,
            });
            return this.json(res, 200, { access_token: `at-${randomBytes(8).toString('hex')}`, token_type: 'Bearer', id_token: idToken });
        }

        if (req.method === 'POST' && url.pathname === '/github/token') {
            const grant = this.takeGrant(await this.body(req));
            // GitHub answers 200 with { error } for a bad code
            if (typeof grant === 'string') return this.json(res, 200, { error: 'bad_verification_code' });
            const token = `gh-${randomBytes(8).toString('hex')}`;
            this.githubTokens.set(token, grant.person);
            return this.json(res, 200, { access_token: token, token_type: 'bearer', scope: 'read:user,user:email' });
        }

        if (req.method === 'GET' && url.pathname.startsWith('/github/api/user')) {
            const person = this.githubTokens.get(String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''));
            if (!person || !req.headers['user-agent']) return this.json(res, 401, { message: 'Bad credentials' });
            if (url.pathname === '/github/api/user/emails') {
                return this.json(res, 200, person.email ? [{ email: person.email, primary: true, verified: person.emailVerified }] : []);
            }
            return this.json(res, 200, { id: Number(person.subject), login: `user${person.subject}`, name: `${person.firstName ?? ''} ${person.lastName ?? ''}`.trim(), email: null });
        }

        this.json(res, 404, { error: 'not_found' });
    }
}
