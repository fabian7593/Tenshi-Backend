import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { assertSafeProductionConfig, findProductionConfigProblems, readDevelopmentConfig } from '@TenshiJS/config/StartupGuard';
import { normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { seedSuperAdmin, seedSuperAdminAtStart } from '@TenshiJS/persistance/Seeder';
import { runSetup } from '@TenshiJS/persistance/Setup';

const ROOT = path.resolve(__dirname, '../..');
const devConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi-config.json'), 'utf8'));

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

describe('StartupGuard', () => {
    it('does nothing outside production', () => {
        expect(() => assertSafeProductionConfig(normalizeConfig(JSON.parse(JSON.stringify(devConfig))), null, { NODE_ENV: 'development' } as any, devConfig)).not.toThrow();
        expect(() => assertSafeProductionConfig(normalizeConfig(JSON.parse(JSON.stringify(devConfig))), null, {} as any, devConfig)).not.toThrow();
    });

    it('refuses to start in production with the tracked development configuration', () => {
        const config = normalizeConfig(JSON.parse(JSON.stringify(devConfig)));
        expect(() => assertSafeProductionConfig(config, path.join(ROOT, 'tenshi-config.json'), { NODE_ENV: 'production' } as any, devConfig))
            .toThrow(/Refusing to start in production/);

        const problems = findProductionConfigProblems(config, devConfig, path.join(ROOT, 'tenshi-config.json'));
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringContaining('development one'),
            'DB.PASSWORD is empty',
            'JWT.MAIN_TOKEN.SECRET_KEY is a development-only value',
            'SERVER.SECRET_API_KEY is a development-only value',
            'SUPER_ADMIN.PASSWORD is a development-only value',
            'SERVER.IS_DEBUGGING is true',
        ]));
    });

    it('never puts a secret value in the error message', () => {
        const config = normalizeConfig(JSON.parse(JSON.stringify(devConfig)));
        let message = '';
        try {
            assertSafeProductionConfig(config, null, { NODE_ENV: 'production' } as any, devConfig);
        } catch (error: any) {
            message = error.message;
        }
        expect(message).not.toBe('');
        for (const value of [devConfig.JWT.MAIN_TOKEN.SECRET_KEY, devConfig.SERVER.SECRET_API_KEY, devConfig.SUPER_ADMIN.PASSWORD]) {
            expect(message).not.toContain(value);
        }
    });

    it('accepts a production configuration with real secrets', () => {
        expect(findProductionConfigProblems(productionConfig(), devConfig, '/run/secrets/tenshi-config.prod.json')).toEqual([]);
        expect(() => assertSafeProductionConfig(productionConfig(), null, { NODE_ENV: 'production' } as any, devConfig)).not.toThrow();
    });

    it('detects a secret copied from the tracked file even without the development marker', () => {
        const tracked = JSON.parse(JSON.stringify(devConfig));
        tracked.JWT.REFRESH_TOKEN.SECRET_KEY = 'x'.repeat(40);
        const config = productionConfig();
        config.JWT.REFRESH_TOKEN.SECRET_KEY = 'x'.repeat(40);
        expect(findProductionConfigProblems(config, tracked)).toContain('JWT.REFRESH_TOKEN.SECRET_KEY still has the value of the tracked tenshi-config.json');
    });

    it('refuses the development email provider "outbox" in production', () => {
        const config = productionConfig();
        config.EMAIL.PROVIDER = 'outbox';
        expect(findProductionConfigProblems(config, devConfig)).toEqual([expect.stringContaining('EMAIL.PROVIDER is "outbox"')]);
    });

    it('detects short and repeated JWT secrets', () => {
        const config = productionConfig();
        config.JWT.MAIN_TOKEN.SECRET_KEY = 'short';
        config.JWT.REGISTER_TOKEN.SECRET_KEY = config.JWT.FORGOT_PASS_TOKEN.SECRET_KEY;
        const problems = findProductionConfigProblems(config, devConfig);
        expect(problems).toContain('JWT.MAIN_TOKEN.SECRET_KEY is shorter than 32 characters');
        expect(problems).toContain('the JWT secrets are not all different');
    });

    it('allows empty optional integration secrets but not development ones', () => {
        const config = productionConfig();
        config.EMAIL.AUTH_PASSWORD = '';
        expect(findProductionConfigProblems(config, devConfig)).toEqual([]);
        config.EMAIL.AUTH_PASSWORD = 'dev-only-mail';
        expect(findProductionConfigProblems(config, devConfig)).toContain('EMAIL.AUTH_PASSWORD is a development-only value');
    });

    it('refuses an administrator email or password that the rules refuse (it could not log in), without printing them', () => {
        const config = productionConfig();
        config.SUPER_ADMIN.PASSWORD = 'nosymbolsorcapitals1';
        config.SUPER_ADMIN.USER_EMAIL = 'admin-at-example';
        const problems = findProductionConfigProblems(config, devConfig);
        expect(problems).toEqual(expect.arrayContaining([
            expect.stringContaining('SUPER_ADMIN.USER_EMAIL is not a valid email'),
            expect.stringContaining('SUPER_ADMIN.PASSWORD does not follow the password policy'),
        ]));
        expect(problems.join('\n')).not.toContain('nosymbolsorcapitals1');
        expect(problems.join('\n')).not.toContain('admin-at-example');
    });

    it('the seed does not create an administrator that could not log in, and setup stops before it touches anything', async () => {
        const config = normalizeConfig(JSON.parse(JSON.stringify(devConfig)));
        config.SUPER_ADMIN.PASSWORD = 'weakpassword';
        // "invalid" is answered before the database is used
        await expect(seedSuperAdmin({} as any, config)).resolves.toBe('invalid');
        const lines: string[] = [];
        const refused = await runSetup(config, [], { log: line => lines.push(line), ask: null }).catch(error => error);
        expect(refused.message).toContain('SUPER_ADMIN.PASSWORD does not follow the password policy');
        expect(refused.message).not.toContain('weakpassword');
        expect(lines).toEqual([]);
        // An empty value is still "skipped": the setup does not create an administrator
        config.SUPER_ADMIN.PASSWORD = '';
        await expect(seedSuperAdmin({} as any, config)).resolves.toBe('skipped');
    });

    it('the start of the server warns, naming the keys and never the values, when the administrator is not valid, and stays quiet otherwise', async () => {
        const config = normalizeConfig(JSON.parse(JSON.stringify(devConfig)));
        config.SUPER_ADMIN.USER_EMAIL = 'not-an-email';
        config.SUPER_ADMIN.PASSWORD = 'weakpassword';
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            await expect(seedSuperAdminAtStart({} as any, config)).resolves.toBe('invalid');
            expect(warn).toHaveBeenCalledTimes(1);
            const text = String(warn.mock.calls[0][0]);
            expect(text).toContain('SUPER_ADMIN.USER_EMAIL');
            expect(text).toContain('SUPER_ADMIN.PASSWORD');
            expect(text).not.toContain('weakpassword');
            expect(text).not.toContain('not-an-email');
            // No administrator in the configuration: skipped, no warning
            warn.mockClear();
            config.SUPER_ADMIN.PASSWORD = '';
            await expect(seedSuperAdminAtStart({} as any, config)).resolves.toBe('skipped');
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it('finds the tracked development configuration in the project folder', () => {
        expect(readDevelopmentConfig([ROOT])?.SERVER?.PORT).toBe(devConfig.SERVER.PORT);
        expect(readDevelopmentConfig([path.join(ROOT, 'does-not-exist')])).toBeNull();
    });
});
