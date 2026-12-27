import fs from 'fs';
import path from 'path';
import ConfigManager, {
    applyEnvOverrides, normalizeConfig, removedConfigKeysIn, resolveAppFile, resolveConfigPath,
    DEV_CONFIG_FILE, PROD_CONFIG_FILE, ENV_OVERRIDES
} from '@TenshiJS/config/ConfigManager';
import { readSampleConfig } from '../support/testConfig';

const ROOT = path.resolve(__dirname, '../..');
const TMP = path.join(ROOT, '.tmp-test', 'config');

function readTrackedConfig(): any {
    return readSampleConfig();
}

beforeAll(() => {
    fs.mkdirSync(TMP, { recursive: true });
});

afterAll(() => {
    fs.rmSync(path.join(ROOT, '.tmp-test', 'config'), { recursive: true, force: true });
});

describe('resolveConfigPath', () => {
    it('uses the explicit path first (backward compatible with getInstance(path))', () => {
        expect(resolveConfigPath('some/explicit.json', { TENSHI_CONFIG: 'other.json' } as any)).toBe(path.resolve('some/explicit.json'));
    });

    it('then TENSHI_CONFIG', () => {
        expect(resolveConfigPath(null, { TENSHI_CONFIG: ' /etc/tenshi/app.json ' } as any)).toBe(path.resolve('/etc/tenshi/app.json'));
    });

    it('selects tenshi-config.prod.json when NODE_ENV=production', () => {
        fs.writeFileSync(path.join(TMP, PROD_CONFIG_FILE), '{}');
        fs.writeFileSync(path.join(TMP, DEV_CONFIG_FILE), '{}');
        expect(resolveConfigPath(null, { NODE_ENV: 'production' } as any, [TMP])).toBe(path.join(TMP, PROD_CONFIG_FILE));
        expect(resolveConfigPath(null, { NODE_ENV: 'development' } as any, [TMP])).toBe(path.join(TMP, DEV_CONFIG_FILE));
        expect(resolveConfigPath(null, {} as any, [TMP])).toBe(path.join(TMP, DEV_CONFIG_FILE));
    });

    it('searches every folder and returns the first candidate when nothing exists', () => {
        const empty = path.join(TMP, 'empty');
        fs.mkdirSync(empty, { recursive: true });
        expect(resolveConfigPath(null, {} as any, [empty, TMP])).toBe(path.join(TMP, DEV_CONFIG_FILE));
        const nowhere = path.join(TMP, 'nowhere');
        expect(resolveConfigPath(null, { NODE_ENV: 'production' } as any, [nowhere])).toBe(path.join(nowhere, PROD_CONFIG_FILE));
    });
});

describe('resolveAppFile', () => {
    it('finds project-relative data files with or without a leading slash', () => {
        expect(resolveAppFile('/tenshi/data/json/regex.json', [ROOT])).toBe(path.join(ROOT, 'tenshi', 'data', 'json', 'regex.json'));
        expect(resolveAppFile('./src/data/json/messages.json', [ROOT])).toBe(path.join(ROOT, 'src', 'data', 'json', 'messages.json'));
    });

    it('keeps an absolute path that exists', () => {
        const file = path.join(ROOT, 'package.json');
        expect(resolveAppFile(file, [TMP])).toBe(file);
    });
});

describe('applyEnvOverrides', () => {
    it('applies the explicit secret overrides and reports only the variable names', () => {
        const config: any = { DB: { PASSWORD: '', PORT: 3306 }, JWT: { MAIN_TOKEN: { SECRET_KEY: 'a' } } };
        const applied = applyEnvOverrides(config, {
            TENSHI_DB_PASSWORD: 'from-env',
            TENSHI_DB_PORT: '3310',
            TENSHI_JWT_MAIN_SECRET: 'main-from-env',
        } as any);
        expect(config.DB.PASSWORD).toBe('from-env');
        expect(config.DB.PORT).toBe(3310);
        expect(config.JWT.MAIN_TOKEN.SECRET_KEY).toBe('main-from-env');
        expect(applied).toEqual(expect.arrayContaining(['TENSHI_DB_PASSWORD', 'TENSHI_DB_PORT', 'TENSHI_JWT_MAIN_SECRET']));
        expect(applied.join(' ')).not.toContain('from-env');
    });

    it('applies generic TENSHI__SECTION__KEY overrides with the type of the current value', () => {
        const config: any = { LOG: { LOG_FILE: true }, SERVER: { PORT: 3000, CORS: { ALLOWED_ORIGINS: [] } }, COMPANY: { NAME: 'x' } };
        applyEnvOverrides(config, {
            TENSHI__LOG__LOG_FILE: 'false',
            TENSHI__SERVER__PORT: '8080',
            TENSHI__SERVER__CORS__ALLOWED_ORIGINS: '["https://app.example.com"]',
            TENSHI__COMPANY__NAME: 'Demo',
            TENSHI__NEW__KEY: 'value',
        } as any);
        expect(config.LOG.LOG_FILE).toBe(false);
        expect(config.SERVER.PORT).toBe(8080);
        expect(config.SERVER.CORS.ALLOWED_ORIGINS).toEqual(['https://app.example.com']);
        expect(config.COMPANY.NAME).toBe('Demo');
        expect(config.NEW.KEY).toBe('value');
    });

    it('rejects values of the wrong type', () => {
        expect(() => applyEnvOverrides({ DB: {} }, { TENSHI_DB_PORT: 'abc' } as any)).toThrow(/TENSHI_DB_PORT/);
        expect(() => applyEnvOverrides({ A: { B: [] } }, { TENSHI__A__B: '[not json' } as any)).toThrow(/TENSHI__A__B/);
    });

    it('covers every sensitive key of the configuration', () => {
        const paths = ENV_OVERRIDES.map(([, dotted]) => dotted);
        expect(paths).toEqual(expect.arrayContaining([
            'DB.PASSWORD', 'SERVER.SECRET_API_KEY', 'SUPER_ADMIN.PASSWORD', 'EMAIL.AUTH_PASSWORD',
            'JWT.MAIN_TOKEN.SECRET_KEY', 'JWT.REFRESH_TOKEN.SECRET_KEY', 'JWT.FORGOT_PASS_TOKEN.SECRET_KEY',
            'JWT.REGISTER_TOKEN.SECRET_KEY', 'FILE_STORAGE.AWS.ACCESS_KEY', 'FILE_STORAGE.AWS.SECRET_ACCESS_KEY',
        ]));
    });
});

describe('normalizeConfig', () => {
    it('A7: SERVER.SUPER_ADMIN_ROLE is the only place of the super admin role (the removed SUPER_ADMIN.ROLE_CODE is not read)', () => {
        expect(normalizeConfig({ SERVER: {}, SUPER_ADMIN: { ROLE_CODE: 'ADMIN' } }).SERVER.SUPER_ADMIN_ROLE).toBeNull();
        expect(normalizeConfig({ SERVER: { SUPER_ADMIN_ROLE: 'ROOT' }, SUPER_ADMIN: {} }).SERVER.SUPER_ADMIN_ROLE).toBe('ROOT');
    });

    it('builds the default SERVER.RATE_LIMIT, enabled regardless of IS_DEBUGGING (the removed MAX_REQUEST_PER_SECOND is not read)', () => {
        const config = normalizeConfig({ SERVER: { MAX_REQUEST_PER_SECOND: 6, IS_DEBUGGING: true } });
        expect(config.SERVER.RATE_LIMIT).toEqual({ ENABLED: true, STORE: 'memory', MAX_REQUESTS: 10, WINDOW_SECONDS: 1, SKIP_PRIVATE_IPS: false });
    });

    it('lists the removed keys a file still has, each with its replacement', () => {
        const found = removedConfigKeysIn({
            AI: { ENABLED: true }, SERVER: { MAX_REQUEST_PER_SECOND: 5, CUSTOMER_REGULAR_ROLE: null }, EMAIL: { SERVICE: '' },
            URL_FILES: { ROLES_JSON: './roles.json' }, ROLES: { SOURCE: 'file' }, MODULES: { ai: true },
        });
        expect(found.map(item => item.key)).toEqual(['AI.ENABLED', 'SERVER.MAX_REQUEST_PER_SECOND', 'SERVER.CUSTOMER_REGULAR_ROLE', 'EMAIL.SERVICE', 'URL_FILES.ROLES_JSON', 'ROLES.SOURCE']);
        expect(found[0].replacement).toBe('MODULES.ai');
        expect(removedConfigKeysIn({ MODULES: { ai: true }, ROLES: { CLIENT_ROLE: 'client' } })).toEqual([]);
        expect(removedConfigKeysIn(undefined)).toEqual([]);
    });

    it('defaults to a closed CORS list, helmet on and no trusted proxy', () => {
        const config = normalizeConfig({ SERVER: {} });
        expect(config.SERVER.CORS).toEqual({ MODE: 'enforce', ALLOWED_ORIGINS: [], ALLOW_CREDENTIALS: true });
        expect(config.SERVER.ENABLE_HELMET).toBe(true);
        expect(config.SERVER.TRUST_PROXY).toBe(false);
    });
});

describe('ConfigManager singleton', () => {
    it('loads the configuration once and reports the file it used', () => {
        const manager = ConfigManager.getInstance();
        expect(ConfigManager.getInstance()).toBe(manager);
        expect(path.basename(manager.getConfigPath())).toBe(DEV_CONFIG_FILE);
        // The unit setup overrides the database port through the environment
        expect(manager.getConfig().DB.PORT).toBe(1);
        expect(manager.getAppliedOverrides()).toEqual(expect.arrayContaining(['TENSHI_DB_PORT']));
    });

    it('throws a clear error when the file does not exist', () => {
        const previous = process.env.TENSHI_CONFIG;
        ConfigManager.resetInstance();
        process.env.TENSHI_CONFIG = path.join(TMP, 'missing.json');
        try {
            expect(() => ConfigManager.getInstance()).toThrow(/Configuration file not found/);
        } finally {
            if (previous === undefined) delete process.env.TENSHI_CONFIG; else process.env.TENSHI_CONFIG = previous;
            ConfigManager.resetInstance();
            ConfigManager.getInstance();
        }
    });
});

describe('tracked tenshi-config.json (development values only)', () => {
    const tracked = readTrackedConfig();

    it('has no database password and no stored test JWT', () => {
        expect(tracked.DB.PASSWORD).toBe('');
        expect(tracked.TEST?.JWT_TEST).toBeUndefined();
    });

    it('only has example.com emails and empty integration secrets', () => {
        expect(tracked.SUPER_ADMIN.USER_EMAIL).toMatch(/@example\.com$/);
        expect(tracked.EMAIL.EMAIL_FROM).toMatch(/@example\.com$/);
        expect(tracked.EMAIL.AUTH_USER).toBe('');
        expect(tracked.EMAIL.AUTH_PASSWORD).toBe('');
        expect(tracked.FILE_STORAGE.AWS.ACCESS_KEY).toBe('');
        expect(tracked.FILE_STORAGE.AWS.SECRET_ACCESS_KEY).toBe('');
    });

    it('marks its secrets as development-only and keeps them distinct', () => {
        const secrets = [tracked.SERVER.SECRET_API_KEY, tracked.JWT.MAIN_TOKEN.SECRET_KEY, tracked.JWT.REFRESH_TOKEN.SECRET_KEY,
                         tracked.JWT.FORGOT_PASS_TOKEN.SECRET_KEY, tracked.JWT.REGISTER_TOKEN.SECRET_KEY, tracked.SUPER_ADMIN.PASSWORD];
        for (const secret of secrets) {
            expect(secret).toMatch(/^dev[-_]?only/i);
        }
        expect(new Set(secrets).size).toBe(secrets.length);
    });

    it('gives every token an expiry and lists public routes as exact routes', () => {
        for (const token of ['MAIN_TOKEN', 'REFRESH_TOKEN', 'FORGOT_PASS_TOKEN', 'REGISTER_TOKEN']) {
            expect(typeof tracked.JWT[token].EXPIRE).toBe('string');
        }
        expect(tracked.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toContain('/auth/login');
        expect(tracked.HTTP_REQUEST.REQUEST_WITHOUT_JWT).not.toContain('/login');
    });

    it('names the super admin role and has none of the removed keys', () => {
        expect(typeof tracked.SERVER.SUPER_ADMIN_ROLE).toBe('string');
        expect(removedConfigKeysIn(tracked)).toEqual([]);
    });
});
