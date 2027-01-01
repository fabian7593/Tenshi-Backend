import path from 'path';
import { randomBytes } from 'crypto';
import { RateLimiterMemory } from 'rate-limiter-flexible';
import ConfigManager, { applyEnvOverrides, normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { missingProviderKeys } from '@TenshiJS/payments/PaymentConfig';
import { findProductionConfigProblems } from '@TenshiJS/config/StartupGuard';
import { getRateLimiter, resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { CORE_MIGRATIONS_DIR, APP_MIGRATIONS_DIR, VECTOR_SAMPLE_MIGRATIONS_DIR } from '@TenshiJS/persistance/MigrationRunner';
// The modules of the application (their migration folders)
import '@index/appModules';
import { readSampleConfig } from '../support/testConfig';

const ROOT = path.resolve(__dirname, '../..');
const devConfig = readSampleConfig();
const strong = () => randomBytes(32).toString('hex');

function productionConfig(): any {
    const config = normalizeConfig(JSON.parse(JSON.stringify(devConfig)));
    config.SERVER.IS_DEBUGGING = false;
    config.SERVER.SECRET_API_KEY = strong();
    config.JWT.MAIN_TOKEN.SECRET_KEY = strong();
    config.JWT.REFRESH_TOKEN.SECRET_KEY = strong();
    config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY = strong();
    config.JWT.REGISTER_TOKEN.SECRET_KEY = strong();
    config.SUPER_ADMIN.PASSWORD = 'Prod#' + strong();
    config.DB.PASSWORD = strong();
    // The key that encrypts the 2FA secrets (the tracked one is a development value)
    config.TWO_FACTOR.ENCRYPTION_KEY = strong();
    // The tracked config uses the fake provider for embeddings: production needs a real model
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

describe('configuration of 2.0', () => {
    it('gives safe defaults to a 1.x configuration file', () => {
        const config = normalizeConfig({ SERVER: {}, DB: { CONNECTION_LIMIT: 150 }, JWT: {}, EMAIL: {}, FILE_STORAGE: { AWS: { BUCKET_NAME: 'b' } } });
        expect(config.DB.SYNCHRONIZE).toBe(false);
        expect(config.DB.MIGRATIONS_RUN).toBe(false);
        expect(config.DB.CONNECTION_LIMIT).toBe(150);
        expect(config.SERVER.MAX_PAGE_SIZE).toBe(200);
        expect(config.HTTP_REQUEST.PAGE_SIZE).toBe(50);
        expect(config.SERVER.FAIL_LOGIN_LOCK_MINUTES).toBe(15);
        expect(config.SERVER.SHUTDOWN_TIMEOUT_MS).toBe(15000);
        expect(config.SERVER.RATE_LIMIT.STORE).toBe('memory');
        expect(config.SERVER.SCOPED_API_KEYS).toEqual([]);
        expect(config.SERVER.TRUSTED_CLIENT_IP).toEqual({ ENABLED: false, HEADER: 'x-client-ip', PROXY_KEY_HEADER: 'x-proxy-key', PROXY_KEY: '' });
        expect(config.JWT.REVOCATION_STORE).toBe('database');
        expect(config.JWT.REVOCATION_CACHE_SECONDS).toBe(5);
        // An S3 bucket of 1.x keeps using S3; no bucket = local files
        expect(config.FILE_STORAGE.PROVIDER).toBe('s3');
        expect(normalizeConfig({}).FILE_STORAGE.PROVIDER).toBe('local');
        expect(config.FILE_STORAGE.LOCAL.PATH).toBe('storage/files');
        expect(config.EMAIL).toEqual(expect.objectContaining({ PROVIDER: 'smtp', HOST: '', PORT: 587, SECURE: false, RESEND_API_KEY: '' }));
        expect(config.VECTOR).toEqual({ DIMENSIONS: 384, DISTANCE: 'cosine', M: 8, MAX_LIMIT: 100 });
        expect(config.MODULES.vector).toBe(false);
        expect(config.DB).toEqual(expect.objectContaining({ TRANSACTION_RETRIES: 2, TRANSACTION_RETRY_DELAY_MS: 50 }));
        expect(config.JOBS).toEqual({ ENABLED: true, TIMEZONE: 'UTC' });
        expect(normalizeConfig({ JWT: { REVOCATION_CACHE_SECONDS: 0 } }).JWT.REVOCATION_CACHE_SECONDS).toBe(0);
    });

    it('reads the new switches from environment texts', () => {
        const config: any = { DB: {}, VECTOR: {}, SERVER: {} };
        applyEnvOverrides(config, { TENSHI__DB__SYNCHRONIZE: 'true', TENSHI__DB__MIGRATIONS_RUN: '1', TENSHI__MODULES__VECTOR: 'yes', TENSHI__VECTOR__DIMENSIONS: '768' } as any);
        const normalized = normalizeConfig(config);
        expect(normalized.DB.SYNCHRONIZE).toBe(true);
        expect(normalized.DB.MIGRATIONS_RUN).toBe(true);
        // An environment variable gives the name in upper case: MODULES keeps it in lower case
        expect(normalized.MODULES.vector).toBe(true);
        expect(normalized.VECTOR.DIMENSIONS).toBe(768);
        expect(normalizeConfig({ DB: { SYNCHRONIZE: 'false' } }).DB.SYNCHRONIZE).toBe(false);
    });

    it('a CHANGE_ME of the installer is a value that is still missing', () => {
        const config: any = { DB: { PASSWORD: '' }, PAYMENTS: { PROVIDERS: { STRIPE: { ENABLED: true, SECRET_KEY: '' } } }, AI: { PROVIDERS: { OPENAI: { API_KEY: '' } } } };
        const applied = applyEnvOverrides(config, {
            TENSHI_DB_PASSWORD: 'CHANGE_ME', TENSHI_PAYMENTS_STRIPE_SECRET_KEY: 'CHANGE_ME', TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET: 'whsec_written',
            TENSHI_AI_OPENAI_API_KEY: 'CHANGE_ME', TENSHI__SERVER__PORT: 'CHANGE_ME',
        });
        expect(applied).toEqual(['TENSHI_PAYMENTS_STRIPE_WEBHOOK_SECRET']);
        expect(config.DB.PASSWORD).toBe('');
        expect(config.AI.PROVIDERS.OPENAI.API_KEY).toBe('');
        expect(missingProviderKeys('STRIPE', config.PAYMENTS.PROVIDERS.STRIPE)).toEqual([expect.stringContaining('SECRET_KEY is empty')]);
    });

    it('the tracked development config is still safe for production checks (and has every new key)', () => {
        for (const key of ['MAX_PAGE_SIZE', 'FAIL_LOGIN_LOCK_MINUTES', 'SHUTDOWN_TIMEOUT_MS', 'TRUSTED_CLIENT_IP', 'SCOPED_API_KEYS']) {
            expect(devConfig.SERVER).toHaveProperty(key);
        }
        expect(devConfig.DB).toEqual(expect.objectContaining({ PASSWORD: '', SYNCHRONIZE: false, MIGRATIONS_RUN: false }));
        expect(devConfig.FILE_STORAGE.PROVIDER).toBe('local');
        expect(devConfig.EMAIL.PROVIDER).toBe('smtp');
        // No provider is built in: the removed SERVICE key is not in the tracked config
        expect(devConfig.EMAIL).not.toHaveProperty('SERVICE');
        expect(devConfig.MODULES.vector).toBe(false);
        expect(devConfig.DB.PORT).toBe(3306);
        expect(devConfig.DB).toEqual(expect.objectContaining({ TRANSACTION_RETRIES: 2, TRANSACTION_RETRY_DELAY_MS: 50 }));
        expect(findProductionConfigProblems(productionConfig(), devConfig)).toEqual([]);
    });

    it('refuses in production: synchronize, a weak proxy key, weak or repeated scoped API keys', () => {
        const config = productionConfig();
        config.DB.SYNCHRONIZE = true;
        config.SERVER.TRUSTED_CLIENT_IP = { ENABLED: true, HEADER: 'x-client-ip', PROXY_KEY_HEADER: 'x-proxy-key', PROXY_KEY: 'short' };
        config.SERVER.SCOPED_API_KEYS = [
            { NAME: 'weak', KEY: 'dev-only-partner', ROUTES: ['/x'] },
            { NAME: 'same', KEY: config.SERVER.SECRET_API_KEY, ROUTES: ['/x'] },
            { NAME: 'good', KEY: strong(), ROUTES: ['/x'] },
        ];
        config.EMAIL.RESEND_API_KEY = 'dev-only-resend';
        expect(findProductionConfigProblems(config, devConfig)).toEqual(expect.arrayContaining([
            'DB.SYNCHRONIZE is true (use the migrations in production)',
            'SERVER.TRUSTED_CLIENT_IP.PROXY_KEY is shorter than 32 characters',
            expect.stringContaining('SERVER.SCOPED_API_KEYS[0].KEY'),
            'SERVER.SCOPED_API_KEYS[1].KEY is the same as SERVER.SECRET_API_KEY',
            'EMAIL.RESEND_API_KEY is a development-only value',
        ]));
        expect(findProductionConfigProblems(config, devConfig).join('\n')).not.toContain('SCOPED_API_KEYS[2]');
    });
});

describe('database pieces without a database', () => {
    const config = ConfigManager.getInstance().getConfig();

    it('the database rate limiter counts in memory until the DataSource is connected', () => {
        resetRateLimitForTests();
        expect(Database.isConnected()).toBe(false);
        expect(getRateLimiter(5, 60, 'database')).toBeInstanceOf(RateLimiterMemory);
        expect(getRateLimiter(5, 60, 'database')).toBe(getRateLimiter(5, 60, 'database'));
        resetRateLimitForTests();
    });

    it('one pool per process sized by DB.CONNECTION_LIMIT, utf8mb4, never synchronize at construction', () => {
        const options: any = Database.buildOptions({ ...config, DB: { ...config.DB, CONNECTION_LIMIT: 7 } }, []);
        expect(options.extra).toEqual({ connectionLimit: 7 });
        expect(options.synchronize).toBe(false);
        expect(options.migrationsRun).toBe(false);
        expect(options.migrationsTableName).toBe('tenshi_migrations');
        expect(options.charset).toBe('utf8mb4_unicode_ci');
        expect(options.database).toBe(config.DB.NAME);
        const server: any = Database.buildOptions(config, [], false);
        expect(server.database).toBeUndefined();
        expect(server.migrations).toEqual([]);
        expect((Database.buildOptions({ ...config, DB: { ...config.DB, TYPE: 'postgres', CONNECTION_LIMIT: 4 } }, []) as any).extra)
            .toEqual({ max: 4, connectionTimeoutMillis: 50_000, options: '-c timezone=UTC -c lock_timeout=50s' });
    });

    it('loads the migrations of a module only when it is on (the vector sample), and the extra folders', () => {
        const withSemantic = (on: boolean) => ({ ...config, MODULES: { ...config.MODULES, vector: on, semantic: on } });
        expect(Database.migrationDirectories(withSemantic(false)).slice(0, 2)).toEqual([CORE_MIGRATIONS_DIR, APP_MIGRATIONS_DIR]);
        expect(Database.migrationDirectories(withSemantic(false))).not.toContain(VECTOR_SAMPLE_MIGRATIONS_DIR);
        expect(Database.migrationDirectories(withSemantic(true))).toContain(VECTOR_SAMPLE_MIGRATIONS_DIR);
        expect(Database.migrationDirectories({ ...config, MODULES: { ...config.MODULES, payments: false } }))
            .not.toContain(path.join(CORE_MIGRATIONS_DIR, 'payments'));
        const extra = path.join(ROOT, '.tmp-test', 'extra-migrations');
        Database.addMigrationDirectory(extra);
        expect(Database.migrationDirectories(config)).toContain(extra);
        Database.removeMigrationDirectory(extra);
        expect(Database.migrationDirectories(config)).not.toContain(extra);
    });

    it('readiness is false without a connection (it never opens one)', async () => {
        expect(await Database.ping(50)).toBe(false);
        expect(Database.current()).toBeNull();
    });
});
