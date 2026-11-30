import fs from 'fs';
import path from 'path';
import { ConstMessagesJson } from '@TenshiJS/consts/Const';

/*
    The message keys of the answers exist in messages.json (tenshi/data/json/messages.json or the
    one of the application, src/data/json/messages.json). A key that is missing reaches the client
    as "Message Missed: KEY".

    It reads the code: the texts in UPPER_SNAKE_CASE passed to successAction(), dynamicError() and
    requireFeature(), every ConstMessagesJson and every disabledMessage of the modules.
*/

const ROOT = path.resolve(__dirname, '../..');
const messages = {
    ...JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi/data/json/messages.json'), 'utf8')),
    ...JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/json/messages.json'), 'utf8')),
};
const statuses = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(ROOT, 'tenshi/data/json/statusResponse.json'), 'utf8'))));

function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return entry.name.endsWith('.ts') ? [full] : [];
    });
}

/** The text of the call that starts at [start] (the "(" after the name), up to its ")". */
function callText(source: string, start: number): string {
    let depth = 0;
    for (let i = start; i < source.length; i++) {
        const char = source[i];
        if (char === '(') depth++;
        if (char === ')') {
            depth--;
            if (depth === 0) return source.slice(start, i + 1);
        }
    }
    return source.slice(start);
}

/** The message keys written as texts in the calls that answer with a message. */
function messageKeysOf(file: string): Array<{ key: string; where: string }> {
    const source = fs.readFileSync(file, 'utf8');
    const found: Array<{ key: string; where: string }> = [];
    const calls = /\b(successAction|dynamicError|requireFeature)\(/g;
    let match: RegExpExecArray | null;
    while ((match = calls.exec(source)) !== null) {
        const text = callText(source, match.index + match[1].length);
        for (const literal of text.match(/["'][A-Z][A-Z0-9_]{2,}["']/g) ?? []) {
            const key = literal.slice(1, -1);
            if (statuses.has(key)) continue;
            const line = source.slice(0, match.index).split('\n').length;
            found.push({ key, where: `${path.relative(ROOT, file)}:${line}` });
        }
    }
    return found;
}

describe('the message keys of the answers exist in messages.json', () => {
    it('every key written in successAction, dynamicError and requireFeature', () => {
        const missing = [...sourceFiles(path.join(ROOT, 'src')), ...sourceFiles(path.join(ROOT, 'tenshi'))]
            .flatMap(messageKeysOf)
            .filter(({ key }) => messages[key] === undefined)
            .map(({ key, where }) => `${where} ${key}`);
        expect(missing).toEqual([]);
    });

    it('every ConstMessagesJson', () => {
        const missing = Object.values(ConstMessagesJson).filter(key => typeof key === 'string' && messages[key] === undefined);
        expect(missing).toEqual([]);
    });

    it('every disabledMessage of the modules, and the general one names the module', () => {
        const { APP_MODULES } = require('@index/appModules');
        for (const module of APP_MODULES) {
            if (module.disabledMessage) expect(messages[module.disabledMessage]).toBeDefined();
        }
        expect(messages.MODULE_DISABLED).toContain('{module}');
    });
});
