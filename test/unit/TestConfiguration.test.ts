import fs from 'fs';
import path from 'path';
import { APP_MODULES } from '@index/appModules';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { setupEnvironment } from '../../automation/TestDatabases';
import { PROJECT_CONFIG_FILE, SAMPLE_CONFIG_FILE, dependenciesIn, modulesTheProjectNeeds, neededModules, readSampleConfig, useProjectConfig, useSampleConfig } from '../support/testConfig';

/*
    The tests say the same whatever the project wrote in its tenshi-config.json: they run on the sample configuration of Tenshi, they do not
    read the file of the project, and the TENSHI_* variables of whoever runs them do not reach them.
*/

const ROOT = path.resolve(__dirname, '../..');
const FOLDERS = ['test/unit', 'test/integration', 'test/e2e', 'test/sandbox', 'test/support'];

function sources(folder: string): string[] {
    return fs.readdirSync(path.join(ROOT, folder), { withFileTypes: true }).flatMap(entry => entry.isDirectory()
        ? sources(`${folder}/${entry.name}`)
        : /\.(ts|js)$/.test(entry.name) ? [`${folder}/${entry.name}`] : []);
}

/** A path to the configuration of the project: from the root constant of a test, from __dirname, or from the working folder. */
const READS_THE_PROJECT = [
    /\(\s*(ROOT|PROJECT_ROOT|PROJECT|REPOSITORY|process\.cwd\(\))\s*,\s*['"`]tenshi-config[^'"`]*\.json/,
    /['"`](\.\.?\/)+tenshi-config[^'"`]*\.json/,
    /(readFileSync|copyFileSync|existsSync|require)\(\s*['"`](\.\/)?tenshi-config/,
    /\bDEV_CONFIG_FILE\)\s*,\s*['"`]utf-?8/,
    /\b(PROJECT_CONFIG_FILE|useProjectConfig)\b/,
];
const readsTheProject = (text: string) => READS_THE_PROJECT.some(pattern => pattern.test(text));

describe('the configuration of the tests', () => {
    it('is the sample one of Tenshi, with throwaway keys', () => {
        expect(process.env.TENSHI_CONFIG).toBe(SAMPLE_CONFIG_FILE);
        expect(ConfigManager.getInstance().getConfigPath()).toBe(SAMPLE_CONFIG_FILE);
        expect(readSampleConfig().JWT.MAIN_TOKEN.SECRET_KEY).toMatch(/^dev[-_]?only/i);
        // Each one is a copy: a test may change it
        readSampleConfig().COMPANY.NAME = 'changed';
        expect(readSampleConfig().COMPANY.NAME).not.toBe('changed');
    });

    it('no test of the framework reads the configuration of the project', () => {
        // testConfig.ts names it, and this test looks for it
        const allowed = ['test/support/testConfig.ts', 'test/support/projectConfig.ts', 'test/unit/TestConfiguration.test.ts'];
        const files = FOLDERS.filter(folder => fs.existsSync(path.join(ROOT, folder))).flatMap(sources).filter(file => !allowed.includes(file));
        expect(files.length).toBeGreaterThan(300);
        const reading = files.filter(file => readsTheProject(fs.readFileSync(path.join(ROOT, file), 'utf8')));
        expect(reading).toEqual([]);
        // support/projectConfig is for the tests of the modules of the project (src/modules)
        const withTheProject = files.filter(file => /['"]\.\.\/support\/projectConfig['"]/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));
        expect(withTheProject.filter(file => !/['"]@(modules|entity|index)\//.test(fs.readFileSync(path.join(ROOT, file), 'utf8')))).toEqual([]);
        // The rule catches what it must, and leaves a copy in a temporary folder alone
        for (const text of ["path.join(ROOT, 'tenshi-config.json')", "require('../../tenshi-config.json')", "fs.readFileSync('tenshi-config.json', 'utf8')",
            "path.resolve(__dirname, '../../tenshi-config.prod.json')", 'path.join(process.cwd(), "tenshi-config.json")']) {
            expect([text, readsTheProject(text)]).toEqual([text, true]);
        }
        expect(readsTheProject("path.join(dir, 'tenshi-config.json')")).toBe(false);
    });

    it('forgets the variables of the project, and keeps the ones written for the tests', () => {
        const before = { ...process.env };
        const mine = { TENSHI__I18N__X: '1', TENSHI_ENV: 'prod', TENSHI_DB_HOST: 'real-server', TENSHI_JWT_MAIN_SECRET: 'real', TENSHI_PAYMENTS_STRIPE_SECRET_KEY: 'real' };
        const ofTheTests = { TENSHI_ENV_FILE: 'a.env', TENSHI_TEST_DB_HOST: 'h', TENSHI_REQUIRE_DB_TESTS: '1', TENSHI_AI_OLLAMA_TESTS: '1', TENSHI_OLLAMA_TEST_MODEL: 'm' };
        try {
            Object.assign(process.env, mine, ofTheTests);
            useSampleConfig(true);
            expect(process.env.TENSHI_PAYMENTS_STRIPE_SECRET_KEY).toBe('real');
            useSampleConfig();
            expect(Object.keys(mine).filter(name => process.env[name] !== undefined)).toEqual([]);
            expect(process.env).toEqual(expect.objectContaining({ ...ofTheTests, TENSHI_CONFIG: SAMPLE_CONFIG_FILE }));
        } finally {
            for (const name of Object.keys(process.env)) if (before[name] === undefined) delete process.env[name];
            Object.assign(process.env, before);
        }
    });

    it('a test of the modules of the project uses its configuration, with the throwaway keys', () => {
        const before = { ...process.env };
        try {
            useProjectConfig();
            expect(process.env.TENSHI_CONFIG).toBe(PROJECT_CONFIG_FILE);
            expect(PROJECT_CONFIG_FILE).toBe(path.join(ROOT, 'tenshi-config.json'));
            expect(process.env.TENSHI_JWT_MAIN_SECRET).toBe(readSampleConfig().JWT.MAIN_TOKEN.SECRET_KEY);
            expect(process.env.TENSHI_SUPER_ADMIN_EMAIL).toBe(readSampleConfig().SUPER_ADMIN.USER_EMAIL);
        } finally {
            for (const name of Object.keys(process.env)) if (before[name] === undefined) delete process.env[name];
            Object.assign(process.env, before);
        }
    });

    it('turns on what the modules of the project need, with the ones those need, and nothing else', () => {
        const ofTenshi = dependenciesIn(path.join(ROOT, 'tenshi/builtin'));
        // Read as text, they are the ones the modules declare
        expect(ofTenshi.get('embeddings')).toEqual(['vector', 'queue']);
        const declared = APP_MODULES.filter(module => ofTenshi.has(module.name));
        expect(declared.length).toBeGreaterThan(20);
        expect(declared.map(module => [module.name, ofTenshi.get(module.name)])).toEqual(declared.map(module => [module.name, [...module.dependsOn ?? []]]));
        const modules = readSampleConfig().MODULES;
        expect(neededModules(new Map([['offers', ['queue', 'embeddings']]]), modules, () => ofTenshi)).toEqual(['embeddings', 'vector']);
        expect(neededModules(new Map([['offers', ['queue']], ['cv', ['offers']]]), modules, () => ofTenshi)).toEqual([]);
        expect(dependenciesIn(path.join(ROOT, 'does-not-exist')).size).toBe(0);
    });

    it('npm run test:setup prepares the databases of the tests with nothing of the project', () => {
        const database = { type: 'mariadb', host: 'h', port: '3313', user: 'u', password: 'p', name: 'app_test' };
        const project = { PATH: 'bin', TENSHI_DB_NAME: 'real', TENSHI_SUPER_ADMIN_PASSWORD: 'real', TENSHI_ENV: 'prod', TENSHI__TENANCY__MODE: 'multi' };
        const env = setupEnvironment(database, project);
        expect(env).toEqual(expect.objectContaining({
            PATH: 'bin', NODE_ENV: 'test', TENSHI_CONFIG: SAMPLE_CONFIG_FILE, TENSHI_DB_HOST: 'h', TENSHI_DB_PORT: '3313', TENSHI_DB_NAME: 'app_test',
            TENSHI__MODULES__credits: 'true', TENSHI__MODULES__vector: 'true',
        }));
        expect(Object.values(env)).not.toContain('real');
        expect(env).not.toHaveProperty('TENSHI_ENV');
        expect(env).not.toHaveProperty('TENSHI__TENANCY__MODE');
        // SQL Server has no vectors: only when a module of the project needs them
        expect('TENSHI__MODULES__vector' in setupEnvironment({ ...database, type: 'mssql' }, project)).toBe(modulesTheProjectNeeds().includes('vector'));
    });
});
