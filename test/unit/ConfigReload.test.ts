import fs from 'fs';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { applyInPlace, changedKeys, parseCandidate, restartKeysOf, RESTART_KEYS } from '@TenshiJS/config/ConfigReload';
import { eventBus } from '@TenshiJS/events/EventBus';

const ROOT = path.resolve(__dirname, '../..');
const DIR = path.join(ROOT, '.tmp-test', `config-reload-${process.pid}-${Date.now().toString(36)}`);
const CONFIG_FILE = path.join(DIR, 'tenshi-config.json');
const devConfig = JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi-config.json'), 'utf8'));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function writeConfig(change: (config: any) => void): void {
    const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    change(config);
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

describe('ConfigReload helpers', () => {
    it('parseCandidate takes a complete JSON object (also with a byte order mark)', () => {
        const result = parseCandidate('﻿' + JSON.stringify(devConfig), devConfig);
        expect(result.problem).toBeNull();
        expect(result.config?.SERVER.PORT).toBe(devConfig.SERVER.PORT);
    });

    it('parseCandidate refuses broken JSON without showing the values, non-objects, missing sections and keys', () => {
        const broken = parseCandidate('{ "SERVER": { "SECRET_API_KEY": "very-secret-value", ', devConfig);
        expect(broken.config).toBeNull();
        expect(broken.problem).toMatch(/not valid JSON/);
        expect(broken.problem).not.toContain('very-secret-value');
        // A syntax error right after a value: the place is reported, never the text around it
        const afterSecret = parseCandidate('{\n  "KEY": "very-secret-value" x }', devConfig);
        expect(afterSecret.problem).toBe('it is not valid JSON (line 2, column 30)');
        expect(broken.problem).toMatch(/^it is not valid JSON \(line 1, column \d+\)$/);
        expect(parseCandidate('{ "SERVER": ', devConfig).problem).toMatch(/^it is not valid JSON( \(.+\))?$/);
        expect(parseCandidate('[1, 2]', devConfig).problem).toBe('it is not a JSON object');

        const withoutAI = { ...devConfig };
        delete withoutAI.AI;
        expect(parseCandidate(JSON.stringify(withoutAI), devConfig).problem).toBe('the section AI is missing');

        const withoutSecret = JSON.parse(JSON.stringify(devConfig));
        withoutSecret.JWT.MAIN_TOKEN.SECRET_KEY = '';
        expect(parseCandidate(JSON.stringify(withoutSecret), devConfig).problem).toBe('JWT.MAIN_TOKEN.SECRET_KEY is missing');
    });

    it('changedKeys lists dotted keys (added, removed, changed), never values', () => {
        expect(changedKeys({ a: 1, b: { c: 2, d: [1] } }, { a: 1, b: { c: 3, d: [1, 2] }, e: 'x' })).toEqual(['b.c', 'b.d', 'e']);
        expect(changedKeys({ a: { b: 1 } }, { a: { b: 1 } })).toEqual([]);
        expect(changedKeys({ a: 1 }, {})).toEqual(['a']);
    });

    it('restartKeysOf keeps the keys read only at start (a section covers its keys)', () => {
        expect(restartKeysOf(['SERVER.PORT', 'MODULES.ai', 'DB.HOST', 'VECTOR.DIMENSIONS', 'VECTOR.MAX_LIMIT', 'SERVER.RATE_LIMIT.MAX_REQUESTS']))
            .toEqual(['SERVER.PORT', 'DB.HOST', 'VECTOR.DIMENSIONS']);
        expect(RESTART_KEYS).toEqual(expect.arrayContaining(['SERVER.PORT', 'DB', 'VECTOR.DIMENSIONS', 'SERVER.CONFIG_HOT_RELOAD']));
        // Read on every transaction although they are under DB
        expect(restartKeysOf(['DB.TRANSACTION_RETRIES', 'DB.TRANSACTION_RETRY_DELAY_MS', 'DB.PORT'])).toEqual(['DB.PORT']);
    });

    it('applyInPlace keeps the objects already in use and removes what is gone', () => {
        const section = { x: 1, y: 2 };
        const target: any = { section, list: [1], gone: true };
        applyInPlace(target, { section: { x: 5 }, list: [2, 3], added: 'a' });
        expect(target.section).toBe(section);
        expect(target).toEqual({ section: { x: 5 }, list: [2, 3], added: 'a' });
    });
});

describe('ConfigManager.reload and watchForChanges (a copy of the configuration)', () => {
    let manager: ConfigManager;

    beforeAll(() => {
        fs.mkdirSync(DIR, { recursive: true });
        const copy = JSON.parse(JSON.stringify(devConfig));
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(copy, null, 2));
        ConfigManager.resetInstance();
        manager = ConfigManager.getInstance(CONFIG_FILE);
    });

    afterAll(() => {
        manager.stopWatching();
        ConfigManager.resetInstance();
        fs.rmSync(DIR, { recursive: true, force: true });
    });

    it('applies a change inside the same objects, applies the environment again, and publishes config.changed', async () => {
        const config = manager.getConfig();
        const aiSection = config.AI;
        const events: any[] = [];
        const unsubscribe = eventBus.on('config.changed', (event) => { events.push(event); });
        try {
            writeConfig(c => { c.MODULES.ai = false; c.LOG.LOG_FILE = true; c.OAUTH.RATE_LIMIT.MAX_REQUESTS = 7; });
            const result = await manager.reload();
            expect(result.applied).toBe(true);
            expect(result.changed).toEqual(['MODULES.ai', 'OAUTH.RATE_LIMIT.MAX_REQUESTS']);
            expect(result.needRestart).toEqual([]);
            expect(manager.getConfig()).toBe(config);
            expect(config.AI).toBe(aiSection);
            expect(config.MODULES.ai).toBe(false);
            // TENSHI__LOG__LOG_FILE=false (set by the unit setup) still wins over the file
            expect(config.LOG.LOG_FILE).toBe(false);
            expect(events).toEqual([{ file: 'tenshi-config.json', changed: result.changed, needRestart: [] }]);
        } finally {
            unsubscribe();
        }
        // The same file again: nothing changed
        expect(await manager.reload()).toEqual({ applied: false, changed: [], needRestart: [], problem: null });
    });

    it('names the keys that need a restart', async () => {
        writeConfig(c => { c.SERVER.PORT = 4999; c.DB.CONNECTION_LIMIT = 3; });
        const result = await manager.reload();
        expect(result.applied).toBe(true);
        expect(result.needRestart).toEqual(expect.arrayContaining(['DB.CONNECTION_LIMIT']));
        // TENSHI_DB_* of the unit setup are applied again, the file's port is taken
        expect(manager.getConfig().DB.PORT).toBe(1);
    });

    it('keeps the configuration in use when the file is broken or removes a section', async () => {
        const before = JSON.stringify(manager.getConfig());
        fs.writeFileSync(CONFIG_FILE, '{ "SERVER": ');
        const broken = await manager.reload();
        expect(broken.applied).toBe(false);
        expect(broken.problem).toMatch(/not valid JSON/);
        expect(JSON.stringify(manager.getConfig())).toBe(before);

        const copy = JSON.parse(JSON.stringify(devConfig));
        delete copy.JWT;
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(copy));
        expect((await manager.reload()).problem).toBe('the section JWT is missing');

        fs.rmSync(CONFIG_FILE);
        expect((await manager.reload()).problem).toMatch(/cannot be read/);
        expect(JSON.stringify(manager.getConfig())).toBe(before);
    });

    it('in production the new file must pass the startup guard (only key names in the reason)', async () => {
        const copy = JSON.parse(JSON.stringify(devConfig));
        copy.MODULES.ai = false;
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(copy, null, 2));
        const previous = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            const result = await manager.reload();
            expect(result.applied).toBe(false);
            expect(result.problem).toMatch(/Refusing to start in production/);
            expect(result.problem).not.toContain(devConfig.JWT.MAIN_TOKEN.SECRET_KEY);
        } finally {
            process.env.NODE_ENV = previous;
        }
        expect((await manager.reload()).applied).toBe(true);
    });

    it('watchForChanges applies a saved file by itself, and says why a broken one is not taken', async () => {
        const lines: string[] = [];
        manager.watchForChanges((line) => lines.push(line), 50);
        manager.watchForChanges((line) => lines.push(line), 50); // a second call does nothing
        expect(manager.isWatching()).toBe(true);
        // The watcher takes its first look at the file asynchronously (on newer Node versions after the first interval):
        // a save made before that look is the starting point, not a change
        await sleep(300);

        writeConfig(c => { c.AI.MAX_TOKENS = 777; });
        for (let i = 0; i < 60 && manager.getConfig().AI.MAX_TOKENS !== 777; i++) await sleep(50);
        expect(manager.getConfig().AI.MAX_TOKENS).toBe(777);
        expect(lines.some(line => line.includes('applied without a restart: AI.MAX_TOKENS'))).toBe(true);

        fs.writeFileSync(CONFIG_FILE, '{ broken');
        for (let i = 0; i < 60 && !lines.some(line => line.includes('NOT applied')); i++) await sleep(50);
        expect(lines.find(line => line.includes('NOT applied'))).toMatch(/configuration in use stays: it is not valid JSON/);
        expect(manager.getConfig().AI.MAX_TOKENS).toBe(777);
        manager.stopWatching();
        expect(manager.isWatching()).toBe(false);
    });
});
