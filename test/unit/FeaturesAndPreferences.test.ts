/**
 * Feature flags (FEATURE_FLAGS and the features of the plans), the requireFeature middleware, the
 * registry of user preferences, and the defaults of the 2c-2 sections for older configuration files.
 */
import ConfigManager, { applyEnvOverrides, normalizeConfig, DEFAULT_MIN_PRORATED_CHARGE, DEFAULT_WEBHOOK_EVENTS } from '@TenshiJS/config/ConfigManager';
import { enabledFeatures, isFeatureEnabled, isFeatureEnabledForUser, planCodeOf, rolloutBucket, setPlanFeaturesSource, setPlanResolver } from '@TenshiJS/features/FeatureFlags';
import { requireFeature } from '@TenshiJS/middlewares/FeatureFlagMiddleware';
import { channelAllowed, checkPreference, PreferenceRegistry, preferenceRegistry, registerPreference } from '@TenshiJS/preferences/PreferenceRegistry';
import { PreferenceService } from '@TenshiJS/preferences/PreferenceService';
import { PreferenceRepository } from '@TenshiJS/preferences/PreferenceRepository';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { fakeRequest, fakeResponse } from '../support/http';

const config = ConfigManager.getInstance().getConfig();
const originalFlags = JSON.parse(JSON.stringify(config.FEATURE_FLAGS));

afterEach(() => {
    config.FEATURE_FLAGS = JSON.parse(JSON.stringify(originalFlags));
    setPlanResolver(async () => 'free');
});
// The features of the plans come from the database (plan_features), through the source billing sets
const SAMPLE_FEATURES: Record<string, string[]> = { free: [], pro: ['branding'] };
beforeEach(() => setPlanFeaturesSource((plan) => SAMPLE_FEATURES[plan] ?? []));

const flag = (overrides: Record<string, unknown>) => ({ ENABLED: true, ROLES: [], USERS: [], PERCENTAGE: null, ...overrides });

describe('feature flags', () => {
    it('the rollout bucket is fixed per flag and user, and spreads users evenly', () => {
        expect(rolloutBucket('a', 'user-1')).toBe(rolloutBucket('a', 'user-1'));
        expect(rolloutBucket('a', 'user-1')).not.toBe(rolloutBucket('b', 'user-1'));
        const inHalf = Array.from({ length: 2000 }, (_, i) => rolloutBucket('half', `user-${i}`)).filter(bucket => bucket < 50).length;
        expect(inHalf).toBeGreaterThan(850);
        expect(inHalf).toBeLessThan(1150);
    });

    it('ENABLED, USERS, ROLES, PERCENTAGE and the plan decide', () => {
        config.FEATURE_FLAGS = {
            everybody: flag({}),
            off: flag({ ENABLED: false, USERS: ['u1'] }),
            users: flag({ USERS: ['u1'] }),
            roles: flag({ ROLES: ['ADMIN'] }),
            none: flag({ PERCENTAGE: 0 }),
            all: flag({ PERCENTAGE: 100 }),
            branding: flag({ PERCENTAGE: 0 }),
        } as any;
        expect(isFeatureEnabled('everybody')).toBe(true);
        expect(isFeatureEnabled('off', { id: 'u1' })).toBe(false);
        expect(isFeatureEnabled('users', { id: 'u1' })).toBe(true);
        expect(isFeatureEnabled('users', { id: 'u2' })).toBe(false);
        expect(isFeatureEnabled('roles', { id: 'u2', role: 'ADMIN' })).toBe(true);
        expect(isFeatureEnabled('roles', { id: 'u2', role: 'CUSTOMER' })).toBe(false);
        expect(isFeatureEnabled('none', { id: 'u2' })).toBe(false);
        expect(isFeatureEnabled('all', { id: 'u2' })).toBe(true);
        expect(isFeatureEnabled('all', null)).toBe(false);
        expect(isFeatureEnabled('unknown', { id: 'u1' })).toBe(false);
        // The sample plan "pro" includes branding
        expect(isFeatureEnabled('branding', { id: 'u2' }, 'pro')).toBe(true);
        expect(isFeatureEnabled('branding', { id: 'u2' }, 'free')).toBe(false);
        delete (config.FEATURE_FLAGS as any).branding;
        expect(isFeatureEnabled('branding', { id: 'u2' }, 'pro')).toBe(true);
        expect(enabledFeatures({ id: 'u1', role: 'ADMIN' }, 'pro')).toEqual(['all', 'branding', 'everybody', 'roles', 'users']);
        expect(enabledFeatures(null)).toEqual(['everybody']);
    });

    it('the plan of the user comes from the resolver billing sets', async () => {
        expect(await planCodeOf(null)).toBeNull();
        expect(await planCodeOf({ id: 'u1' })).toBe('free');
        setPlanResolver(async (userId) => (userId === 'paying' ? 'pro' : 'free'));
        expect(await isFeatureEnabledForUser('branding', { id: 'paying' })).toBe(true);
        expect(await isFeatureEnabledForUser('branding', { id: 'other' })).toBe(false);
    });

    it('requireFeature: a switch of the configuration, or a flag of the user; off = 404 with a message', async () => {
        config.FEATURE_FLAGS = { reports: flag({ USERS: ['u1'] }) } as any;
        const run = async (middleware: any, jwtData: any) => {
            const res = fakeResponse();
            res.locals.jwtData = jwtData;
            const next = jest.fn();
            await middleware(fakeRequest(), res, next);
            return { res, next };
        };
        expect((await run(requireFeature(() => true, 'AI_DISABLED'), null)).next).toHaveBeenCalled();
        const off = await run(requireFeature(() => false, 'AI_DISABLED'), null);
        expect(off.res.statusCode).toBe(404);
        expect((await run(requireFeature('reports'), { id: 'u1' })).next).toHaveBeenCalled();
        const denied = await run(requireFeature('reports'), { id: 'u2' });
        expect(denied.res.statusCode).toBe(404);
        expect(denied.res.body.info).toMatch(/not available for your account/);
        setPlanResolver(async () => { throw new Error('database down'); });
        expect((await run(requireFeature('reports'), { id: 'u1' })).res.statusCode).toBe(404);
    });
});

describe('user preferences: the registry', () => {
    it('has language, theme and notification_channels with their defaults and values', () => {
        const described = preferenceRegistry.describe();
        expect(described.map(item => item.key)).toEqual(expect.arrayContaining(['language', 'theme', 'notification_channels']));
        expect(described.find(item => item.key === 'language')).toEqual(expect.objectContaining({ type: 'enum', default: 'en', values: ['en', 'es', 'pt-BR', 'zh-CN', 'ja'] }));
        expect(described.find(item => item.key === 'theme')!.default).toBe('system');
        expect(described.find(item => item.key === 'notification_channels')).toEqual(expect.objectContaining({ default: {}, values: ['email', 'in_app'] }));
        const original = config.SERVER.DEFAULT_LANGUAGE;
        config.SERVER.DEFAULT_LANGUAGE = 'fr';
        expect(preferenceRegistry.get('language')!.defaultValue()).toBe('en');
        config.SERVER.DEFAULT_LANGUAGE = original;
    });

    it('checks each type and names the key in the problem', () => {
        const language = preferenceRegistry.get('language')!;
        expect(checkPreference(language, 'es')).toEqual({ ok: true, value: 'es' });
        // Any form of a tag is saved as the supported code; another language, or Traditional Chinese, is refused
        expect(checkPreference(language, 'pt_br')).toEqual({ ok: true, value: 'pt-BR' });
        expect(checkPreference(language, 'ja-JP')).toEqual({ ok: true, value: 'ja' });
        expect(checkPreference(language, 'zh-TW').ok).toBe(false);
        expect(checkPreference(language, 'de')).toEqual({ ok: false, problem: 'language: must be one of en, es, pt-BR, zh-CN, ja' });
        expect(checkPreference({ key: 'flag', type: 'boolean', description: '', defaultValue: () => false }, 'yes')).toEqual(expect.objectContaining({ ok: false }));
        expect(checkPreference({ key: 'flag', type: 'boolean', description: '', defaultValue: () => false }, true)).toEqual({ ok: true, value: true });
        const nickname = { key: 'nickname', type: 'string' as const, description: '', defaultValue: () => '', maxLength: 5 };
        expect(checkPreference(nickname, 'abc').ok).toBe(true);
        expect(checkPreference(nickname, 'abcdef').ok).toBe(false);
        expect(checkPreference({ ...nickname, maxLength: undefined }, 'x'.repeat(200)).ok).toBe(true);
        expect(checkPreference({ key: 'e', type: 'enum', description: '', defaultValue: () => '' }, 'a').ok).toBe(false);

        const channels = preferenceRegistry.get('notification_channels')!;
        expect(checkPreference(channels, { WELCOME: ['in_app', 'in_app'], '*': ['email'] })).toEqual({ ok: true, value: { WELCOME: ['in_app'], '*': ['email'] } });
        expect(checkPreference(channels, ['email']).ok).toBe(false);
        expect(checkPreference(channels, { 'bad code!': ['email'] }).ok).toBe(false);
        expect(checkPreference(channels, { WELCOME: ['sms'] }).ok).toBe(false);
        expect(checkPreference(channels, { WELCOME: 'email' }).ok).toBe(false);
        const many: Record<string, string[]> = {};
        for (let i = 0; i < 101; i++) many[`C${i}`] = ['email'];
        expect(checkPreference(channels, many).ok).toBe(false);
    });

    it('the channels of a code, else of "*", else every channel', () => {
        expect(channelAllowed({ WELCOME: ['in_app'] }, 'WELCOME', 'email')).toBe(false);
        expect(channelAllowed({ WELCOME: ['in_app'] }, 'OTHER', 'email')).toBe(true);
        expect(channelAllowed({ '*': [] }, 'OTHER', 'in_app')).toBe(false);
        expect(channelAllowed(null, 'X', 'email')).toBe(true);
    });

    it('an application registers its own keys (names checked)', () => {
        const registry = new PreferenceRegistry();
        expect(() => registry.register({ key: 'Bad-Key', type: 'boolean', description: '', defaultValue: () => true })).toThrow(/lower case/);
        registry.register({ key: 'weekly_digest', type: 'boolean', description: 'x', defaultValue: () => true });
        expect(registry.list()).toHaveLength(1);
        registerPreference({ key: 'test_only_pref', type: 'boolean', description: '', defaultValue: () => false });
        expect(preferenceRegistry.get('test_only_pref')).not.toBeNull();
    });
});

describe('2c-2 configuration: safe defaults for older files, and the environment variables', () => {
    it('a 1.x configuration gets the queue on, webhooks and payments off, one free plan and no flags', () => {
        const old = normalizeConfig({ SERVER: {}, DB: {}, JWT: {} });
        expect(old.EMAIL.USE_QUEUE).toBe(false);
        expect(old.QUEUE).toEqual(expect.objectContaining({ CONCURRENCY: 2, MAX_ATTEMPTS: 5, LEASE_SECONDS: 60, RETENTION_DAYS: 7 }));
        expect(old.WEBHOOKS).toEqual(expect.objectContaining({ BLOCK_PRIVATE_NETWORKS: 'auto', ENCRYPTION_KEY: '', MAX_ATTEMPTS: 6 }));
        // The switches of the modules: the queue on, webhooks, payments, AI, OAuth and vectors off
        expect(old.MODULES).toEqual({ ai: false, oauth: false, payments: false, webhooks: false, queue: true, vector: false });
        expect(old.WEBHOOKS.EVENTS).toEqual([...DEFAULT_WEBHOOK_EVENTS]);
        expect(old.FEATURE_FLAGS).toEqual({});
        expect(old.PREFERENCES).toEqual({ LANGUAGES: ['en', 'es', 'pt-BR', 'zh-CN', 'ja'], THEMES: ['system', 'light', 'dark'] });
        // The plans live in the database; PLANS keeps only the policies of billing
        expect(old.PLANS).toEqual({ GRACE_DAYS: 3, CACHE_CHECK_SECONDS: 1, DOWNGRADE_AT_PERIOD_END: true, EXPIRY_NOTICE_DAYS: 7, AUTO_RENEWAL_NOTICE_DAYS: 15, TIMEZONE: 'UTC', RETRY_DAYS: [1, 2], TRIAL_NOTICE_DAYS: 3, TRIAL_PER_OWNER_ACCOUNT: true, TRIAL_PAYMENT_METHOD: 'end', RENEWAL_NOTICE_DAYS: 7, MAINTENANCE_INTERVAL_MINUTES: 60, INTENT_TTL_DAYS: 7,
            MIN_PRORATED_CHARGE: DEFAULT_MIN_PRORATED_CHARGE });
        // The minimum of Stripe where it is more than 50 minor units; every other currency takes DEFAULT
        expect(DEFAULT_MIN_PRORATED_CHARGE).toEqual(expect.objectContaining({ DEFAULT: 50, MXN: 1000, AED: 200 }));
        // Not on the page of Stripe: 300 colones and 2,000 pesos, about half a dollar (2.1r.2)
        expect(DEFAULT_MIN_PRORATED_CHARGE).toEqual(expect.objectContaining({ CRC: 30000, COP: 200000 }));
        expect(old.PAYMENTS).toEqual(expect.objectContaining({ PROVIDERS: {}, CURRENCY: 'USD', ALLOW_TEST_MODE: false }));
        expect(old.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toEqual(expect.arrayContaining(['/plans', '/payments/webhooks/:provider']));
        expect(old.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY).toContain('/payments/webhooks/:provider');
    });

    it('normalizes odd values: flags written as booleans, a percentage out of range, plan keys, provider names', () => {
        const config2 = normalizeConfig({
            SERVER: {}, DB: {}, JWT: {},
            QUEUE: { CONCURRENCY: 500, POLL_INTERVAL_MS: 1, LEASE_SECONDS: 1 },
            WEBHOOKS: { BLOCK_PRIVATE_NETWORKS: 'false', ALLOWED_HOSTS: 'A.example.com, b.example.com', EVENTS: 'payment.succeeded' },
            FEATURE_FLAGS: { on: true, off: false, big: { ENABLED: 'yes', PERCENTAGE: 150 }, bad: { ENABLED: true, PERCENTAGE: 'x' }, list: 'nonsense' },
            PREFERENCES: { LANGUAGES: [], THEMES: [] },
            PLANS: { CATALOG: { pro: { PRICE: '700' } }, GRACE_DAYS: '5', DOWNGRADE_AT_PERIOD_END: 'false', TIMEZONE: 'Mars/Olympus',
                     MIN_PRORATED_CHARGE: { default: 0, crc: '45000', MXN: -5, dollars: 10, GBP: 30.9 } },
            MODULES: { payments: true }, PAYMENTS: { DEFAULT_PROVIDER: ' FAKE ', CURRENCY: 'crc', PROVIDERS: { stripe: { ENABLED: 1, SECRET_KEY: 'k' } } },
        });
        expect(config2.QUEUE).toEqual(expect.objectContaining({ CONCURRENCY: 50, POLL_INTERVAL_MS: 50, LEASE_SECONDS: 5 }));
        expect(config2.WEBHOOKS.BLOCK_PRIVATE_NETWORKS).toBe(false);
        expect(config2.WEBHOOKS.ALLOWED_HOSTS).toEqual(['a.example.com', 'b.example.com']);
        expect(config2.WEBHOOKS.EVENTS).toEqual(['payment.succeeded']);
        expect(config2.FEATURE_FLAGS.on.ENABLED).toBe(true);
        expect(config2.FEATURE_FLAGS.off.ENABLED).toBe(false);
        expect(config2.FEATURE_FLAGS.big).toEqual(expect.objectContaining({ ENABLED: true, PERCENTAGE: 100 }));
        expect(config2.FEATURE_FLAGS.bad.PERCENTAGE).toBeNull();
        expect(config2.FEATURE_FLAGS.list.ENABLED).toBe(false);
        expect(config2.PREFERENCES).toEqual({ LANGUAGES: ['en'], THEMES: ['system'] });
        // An old CATALOG is not part of the configuration any more (the start imports it once); an unknown time zone is UTC
        expect(config2.PLANS).toEqual({ GRACE_DAYS: 5, CACHE_CHECK_SECONDS: 1, DOWNGRADE_AT_PERIOD_END: false, EXPIRY_NOTICE_DAYS: 7, AUTO_RENEWAL_NOTICE_DAYS: 15, TIMEZONE: 'UTC', RETRY_DAYS: [1, 2], TRIAL_NOTICE_DAYS: 3, TRIAL_PER_OWNER_ACCOUNT: true, TRIAL_PAYMENT_METHOD: 'end', RENEWAL_NOTICE_DAYS: 7, MAINTENANCE_INTERVAL_MINUTES: 60, INTENT_TTL_DAYS: 7,
            // What the project says goes over the built-in minimums; what is not a currency or an amount is left out
            MIN_PRORATED_CHARGE: { ...DEFAULT_MIN_PRORATED_CHARGE, DEFAULT: 0, CRC: 45000, GBP: 30 } });
        expect(config2.PAYMENTS).toEqual(expect.objectContaining({ DEFAULT_PROVIDER: 'fake', CURRENCY: 'CRC' }));
        expect(config2.MODULES.payments).toBe(true);
        expect(config2.PAYMENTS).not.toHaveProperty('ENABLED');
        expect(config2.PAYMENTS.PROVIDERS.STRIPE.ENABLED).toBe(true);
    });

    it('2.2: with the module preferences off nobody chose anything: the defaults, without reading a table that is not there', async () => {
        const active = jest.spyOn(moduleRegistry, 'isActive').mockImplementation(name => name !== 'preferences');
        const table = jest.spyOn(PreferenceRepository.prototype as any, 'getEntityManager').mockRejectedValue(new Error('No metadata for "UserPreference" was found.'));
        const account = jest.spyOn(PreferenceRepository.prototype, 'accountLanguage').mockResolvedValue('es');
        try {
            const service = new PreferenceService();
            expect(await service.allowsChannel('u1', 'WELCOME', 'email')).toBe(true);
            expect(await service.languageOf('u1')).toBeNull();
            expect(await service.getAll('u1')).toMatchObject({ notification_channels: {}, language: 'es' });
            expect(table).not.toHaveBeenCalled();
        } finally { active.mockRestore(); table.mockRestore(); account.mockRestore(); }
    });

    it('TENSHI_PAYMENTS_<PROVIDER>_<KEY> and TENSHI_WEBHOOKS_ENCRYPTION_KEY set the secrets (only the names are reported)', () => {
        const target: any = { PAYMENTS: { PROVIDERS: {} } };
        const applied = applyEnvOverrides(target, {
            TENSHI_PAYMENTS_STRIPE_SECRET_KEY: 'example-stripe-key', TENSHI_PAYMENTS_PAYPAL_CLIENT_SECRET: 'p', TENSHI_PAYMENTS_TILOPAY_API_PASSWORD: 't',
            TENSHI_WEBHOOKS_ENCRYPTION_KEY: 'w', TENSHI_PAYMENTS_STRIPE_UNKNOWN: 'ignored',
        } as any);
        expect(target.PAYMENTS.PROVIDERS.STRIPE.SECRET_KEY).toBe('example-stripe-key');
        expect(target.PAYMENTS.PROVIDERS.PAYPAL.CLIENT_SECRET).toBe('p');
        expect(target.PAYMENTS.PROVIDERS.TILOPAY.API_PASSWORD).toBe('t');
        expect(target.WEBHOOKS.ENCRYPTION_KEY).toBe('w');
        expect(applied).toEqual(expect.arrayContaining(['TENSHI_PAYMENTS_STRIPE_SECRET_KEY', 'TENSHI_WEBHOOKS_ENCRYPTION_KEY']));
        expect(applied).not.toContain('TENSHI_PAYMENTS_STRIPE_UNKNOWN');
        expect(JSON.stringify(applied)).not.toContain('example-stripe-key');
    });
});
