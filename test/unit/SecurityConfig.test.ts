import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { applyEnvOverrides, normalizeConfig, SECURITY_ROUTES_WITHOUT_JWT, SECURITY_ROUTES_WITHOUT_API_KEY, BILLING_ROUTES_WITHOUT_JWT, BILLING_ROUTES_WITHOUT_API_KEY, LEAD_ROUTES_WITHOUT_JWT, FILE_ROUTES_WITHOUT_JWT, FILE_ROUTES_WITHOUT_API_KEY, OPENAPI_ROUTES_WITHOUT_JWT, OPENAPI_ROUTES_WITHOUT_API_KEY, MCP_ROUTES_WITHOUT_JWT, MCP_ROUTES_WITHOUT_API_KEY, CUSTOMER_CHAT_ROUTES_WITHOUT_JWT, CUSTOMER_CHAT_ROUTES_WITHOUT_API_KEY } from '@TenshiJS/config/ConfigManager';
import { findProductionConfigProblems } from '@TenshiJS/config/StartupGuard';

const ROOT = path.resolve(__dirname, '../..');
const devConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi-config.json'), 'utf8'));
const strong = () => randomBytes(32).toString('hex');

function productionConfig(): any {
    const config: any = normalizeConfig(JSON.parse(JSON.stringify(devConfig)));
    config.SERVER.IS_DEBUGGING = false;
    config.SERVER.SECRET_API_KEY = strong();
    for (const token of ['MAIN_TOKEN', 'REFRESH_TOKEN', 'FORGOT_PASS_TOKEN', 'REGISTER_TOKEN']) config.JWT[token].SECRET_KEY = strong();
    config.SUPER_ADMIN.PASSWORD = 'Prod#' + strong();
    config.DB.PASSWORD = strong();
    config.TWO_FACTOR.ENCRYPTION_KEY = strong();
    config.AI.PROFILES.embeddings = { PROVIDER: 'ollama', EMBEDDING_MODEL: 'nomic-embed-text' };
    // The keys of the webhooks and of the payments, the fake provider off, https return addresses
    config.WEBHOOKS.ENCRYPTION_KEY = strong();
    // The key of the credentials of the external MCP servers (the tracked one is a development value)
    config.MCP.ENCRYPTION_KEY = strong();
    config.PAYMENTS.PROVIDERS.FAKE.ENABLED = false;
    config.PAYMENTS.PROVIDERS.FAKE.WEBHOOK_SECRET = '';
    config.PAYMENTS.RETURN_URL = 'https://app.example.com/billing/return';
    config.PAYMENTS.CANCEL_URL = 'https://app.example.com/billing/cancel';
    return config;
}

describe('2c configuration: safe defaults for configs without the new sections', () => {
    it('a 1.x configuration gets OAUTH off, 2FA without key, audit on, the privacy defaults and the public routes', () => {
        const config = normalizeConfig({ SERVER: {}, DB: {}, JWT: {}, HTTP_REQUEST: { REQUEST_WITHOUT_JWT: ['/auth/login'] } });
        expect(config.OAUTH).toEqual(expect.objectContaining({ PROVIDERS: {}, ALLOW_SIGNUP: true, STATE_TTL_SECONDS: 600, EXCHANGE_CODE_TTL_SECONDS: 60 }));
        expect(config.MODULES.oauth).toBe(false);
        expect(config.OAUTH.RATE_LIMIT).toEqual({ ENABLED: true, MAX_REQUESTS: 30, WINDOW_SECONDS: 60 });
        expect(config.TWO_FACTOR).toEqual(expect.objectContaining({ ENCRYPTION_KEY: '', CHALLENGE_TTL_SECONDS: 300, MAX_ATTEMPTS: 5, REQUIRED_ROLES: [], RECOVERY_CODES: 10 }));
        expect(config.AUDIT).toEqual(expect.objectContaining({ ENABLED: true, RETENTION_DAYS: 365 }));
        expect(config.AUDIT.MASK_FIELDS).toContain('password');
        expect(config.PRIVACY).toEqual({ CONSENT_TYPES: ['terms', 'privacy', 'marketing'], REAUTH_MAX_AGE_SECONDS: 300, REQUIRED_CONSENTS: [] });
        expect(config.SERVER.CONFIG_HOT_RELOAD).toBe(true);
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toEqual(['/auth/login', ...SECURITY_ROUTES_WITHOUT_JWT, ...BILLING_ROUTES_WITHOUT_JWT, ...FILE_ROUTES_WITHOUT_JWT, ...OPENAPI_ROUTES_WITHOUT_JWT, ...MCP_ROUTES_WITHOUT_JWT, ...CUSTOMER_CHAT_ROUTES_WITHOUT_JWT, ...LEAD_ROUTES_WITHOUT_JWT]);
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY).toEqual([...SECURITY_ROUTES_WITHOUT_API_KEY, ...BILLING_ROUTES_WITHOUT_API_KEY, ...FILE_ROUTES_WITHOUT_API_KEY, ...OPENAPI_ROUTES_WITHOUT_API_KEY, ...MCP_ROUTES_WITHOUT_API_KEY, ...CUSTOMER_CHAT_ROUTES_WITHOUT_API_KEY]);
        // Normalizing twice adds nothing twice
        expect(normalizeConfig(config).HTTP_REQUEST.REQUEST_WITHOUT_JWT.filter(r => r === '/auth/2fa/verify')).toHaveLength(1);
    });

    it('reads the providers, lists written as text, and caps the recovery codes', () => {
        const config = normalizeConfig({
            MODULES: { oauth: true },
            OAUTH: { PROVIDERS: { GOOGLE: { ENABLED: 'yes', CLIENT_ID: 'id', SCOPES: 'openid, email', PKCE: 'false' } } },
            TWO_FACTOR: { REQUIRED_ROLES: 'ADMIN,STAFF', RECOVERY_CODES: 500, MAX_ATTEMPTS: 0 },
            AUDIT: { ENABLED: 0, RETENTION_DAYS: 0, MASK_FIELDS: ['secret'] },
            PRIVACY: { CONSENT_TYPES: [] },
        });
        expect(config.MODULES.oauth).toBe(true);
        expect(config.OAUTH).not.toHaveProperty('ENABLED');
        expect(config.OAUTH.PROVIDERS.GOOGLE).toEqual(expect.objectContaining({ ENABLED: true, CLIENT_ID: 'id', CLIENT_SECRET: '', SCOPES: ['openid', 'email'], PKCE: false }));
        expect(config.TWO_FACTOR.REQUIRED_ROLES).toEqual(['ADMIN', 'STAFF']);
        expect(config.TWO_FACTOR.RECOVERY_CODES).toBe(50);
        expect(config.TWO_FACTOR.MAX_ATTEMPTS).toBe(5);
        expect(config.AUDIT).toEqual({ ENABLED: false, RETENTION_DAYS: 0, MASK_FIELDS: ['secret'], SECURITY_RETENTION_DAYS: 730 });
        expect(config.PRIVACY.CONSENT_TYPES).toEqual([]);
    });

    it('takes the secrets from the environment (TENSHI_OAUTH_<NAME>_*, TENSHI_TWO_FACTOR_ENCRYPTION_KEY), naming only the variables', () => {
        const config: any = { OAUTH: { PROVIDERS: {} } };
        const applied = applyEnvOverrides(config, {
            TENSHI_OAUTH_GITHUB_CLIENT_ID: 'gh-id', TENSHI_OAUTH_GITHUB_CLIENT_SECRET: 'gh-secret',
            TENSHI_OAUTH_LINKEDIN_REDIRECT_URI: 'https://api.example.com/auth/oauth/linkedin/callback',
            TENSHI_TWO_FACTOR_ENCRYPTION_KEY: 'k'.repeat(40), TENSHI_OAUTH_GOOGLE_OTHER: 'ignored',
        } as any);
        expect(config.OAUTH.PROVIDERS.GITHUB).toEqual({ CLIENT_ID: 'gh-id', CLIENT_SECRET: 'gh-secret' });
        expect(config.OAUTH.PROVIDERS.LINKEDIN.REDIRECT_URI).toBe('https://api.example.com/auth/oauth/linkedin/callback');
        expect(config.TWO_FACTOR.ENCRYPTION_KEY).toHaveLength(40);
        expect(applied).toEqual(expect.arrayContaining(['TENSHI_OAUTH_GITHUB_CLIENT_SECRET', 'TENSHI_TWO_FACTOR_ENCRYPTION_KEY']));
        expect(applied).not.toContain('TENSHI_OAUTH_GOOGLE_OTHER');
        expect(applied.join(' ')).not.toContain('gh-secret');
    });

    it('the tracked development config has the 2c keys with safe values (everything off, no real secret)', () => {
        expect(devConfig.MODULES.oauth).toBe(false);
        for (const provider of Object.values<any>(devConfig.OAUTH.PROVIDERS)) {
            expect(provider).toEqual(expect.objectContaining({ ENABLED: false, CLIENT_ID: '', CLIENT_SECRET: '' }));
        }
        expect(devConfig.TWO_FACTOR.ENCRYPTION_KEY).toMatch(/^dev-only-/);
        expect(devConfig.SERVER.CONFIG_HOT_RELOAD).toBe(true);
        expect(findProductionConfigProblems(productionConfig(), devConfig)).toEqual([]);
    });
});

describe('2c production rules (StartupGuard)', () => {
    it('refuses the development 2FA key, a short one, and roles that require 2FA without a key', () => {
        const config = productionConfig();
        config.TWO_FACTOR.ENCRYPTION_KEY = devConfig.TWO_FACTOR.ENCRYPTION_KEY;
        expect(findProductionConfigProblems(config, devConfig)).toContain('TWO_FACTOR.ENCRYPTION_KEY is a development-only value');
        config.TWO_FACTOR.ENCRYPTION_KEY = 'short-key';
        expect(findProductionConfigProblems(config, devConfig)).toContain('TWO_FACTOR.ENCRYPTION_KEY is shorter than 32 characters');
        config.TWO_FACTOR.ENCRYPTION_KEY = '';
        expect(findProductionConfigProblems(config, devConfig)).toEqual([]);
        config.TWO_FACTOR.REQUIRED_ROLES = ['ADMIN'];
        expect(findProductionConfigProblems(config, devConfig)).toContain('TWO_FACTOR.REQUIRED_ROLES is set but TWO_FACTOR.ENCRYPTION_KEY is empty');
    });

    it('a provider that is on needs its id and secret and https addresses; a provider that is off is ignored', () => {
        const config = productionConfig();
        config.MODULES.oauth = true;
        config.OAUTH.FRONTEND_REDIRECT_URL = 'http://app.example.com/callback';
        config.OAUTH.PROVIDERS.GOOGLE = { ENABLED: true, CLIENT_ID: 'id', CLIENT_SECRET: '', REDIRECT_URI: 'http://api.example.com/cb', SCOPES: [], TOKEN_URL: 'http://token.example.com' };
        config.OAUTH.PROVIDERS.GITHUB = { ENABLED: true, CLIENT_ID: '', CLIENT_SECRET: 'dev-only-x', REDIRECT_URI: 'https://api.example.com/cb', SCOPES: [] };
        config.OAUTH.PROVIDERS.LINKEDIN = { ENABLED: false, CLIENT_ID: '', CLIENT_SECRET: '', REDIRECT_URI: 'http://x', SCOPES: [] };
        const problems = findProductionConfigProblems(config, devConfig);
        expect(problems).toEqual(expect.arrayContaining([
            'OAUTH.FRONTEND_REDIRECT_URL must be an https address',
            'OAUTH.PROVIDERS.GOOGLE.CLIENT_SECRET is empty (set TENSHI_OAUTH_GOOGLE_CLIENT_SECRET)',
            'OAUTH.PROVIDERS.GOOGLE.REDIRECT_URI must be an https address',
            'OAUTH.PROVIDERS.GOOGLE.TOKEN_URL must be an https address',
            'OAUTH.PROVIDERS.GITHUB.CLIENT_ID is empty (set TENSHI_OAUTH_GITHUB_CLIENT_ID)',
            'OAUTH.PROVIDERS.GITHUB.CLIENT_SECRET is a development-only value',
        ]));
        expect(problems.join(' ')).not.toContain('LINKEDIN');

        config.OAUTH.FRONTEND_REDIRECT_URL = 'https://app.example.com/callback';
        config.OAUTH.PROVIDERS.GOOGLE = { ENABLED: true, CLIENT_ID: 'id', CLIENT_SECRET: strong(), REDIRECT_URI: 'https://api.example.com/cb', SCOPES: [] };
        config.OAUTH.PROVIDERS.GITHUB.ENABLED = false;
        config.OAUTH.PROVIDERS.GITHUB.CLIENT_SECRET = '';
        expect(findProductionConfigProblems(config, devConfig)).toEqual([]);
    });
});
