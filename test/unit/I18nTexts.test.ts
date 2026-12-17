import fs from 'fs';
import os from 'os';
import path from 'path';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Language, SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { I18N_DIRECTORY, TEXT_AREAS, hasText, languagesWithFiles, setTextsDirectoryForTests, textsFor, textsOf, translate } from '@TenshiJS/i18n/Texts';

/*
    2.1s: every text a person sees exists in the five languages. This reads every file of tenshi/data/json/i18n and of emailMessages,
    so it fails when a key is missing or left over in a language, when its variables are not the ones of English, or when a text is
    empty; and it checks the loader: the language, else the default one, else English, never the raw key, with one line in the log.
*/

const EMAILS = path.join(I18N_DIRECTORY, '..', 'emailMessages');
const read = (file: string): Record<string, unknown> => JSON.parse(fs.readFileSync(file, 'utf8'));
/** {name} in the texts of i18n, {{ name }} in the ones of the emails; each variable once, sorted. */
const variablesOf = (text: string): string[] => [...new Set([...text.matchAll(/\{\{?\s*([A-Za-z0-9_]+)\s*\}?\}/g)].map(match => match[1]))].sort();

/** The body of these two emails is what the super admin wrote: they have no text of their own. */
const EMPTY_ON_PURPOSE = ['newsEmailMessage', 'notificationEmailMessage'];

const FILES: Array<{ name: string; file: (language: Language) => string }> = [
    ...TEXT_AREAS.map(area => ({ name: `i18n/${area}`, file: (language: Language) => path.join(I18N_DIRECTORY, `${area}.${language}.json`) })),
    { name: 'emailMessages', file: language => path.join(EMAILS, `emailMessages.${language}.json`) },
];

describe('the texts of the five languages', () => {
    for (const { name, file } of FILES) {
        const english = read(file('en')) as Record<string, string>;

        for (const language of SUPPORTED_LANGUAGES) {
            it(`${name}.${language}.json has the keys and the variables of English, and no empty text`, () => {
                const texts = read(file(language));
                expect({ missing: Object.keys(english).filter(key => !(key in texts)), extra: Object.keys(texts).filter(key => !(key in english)) })
                    .toEqual({ missing: [], extra: [] });
                const empty = Object.entries(texts).filter(([, text]) => typeof text !== 'string' || text.trim() === '').map(([key]) => key);
                expect(empty.filter(key => !EMPTY_ON_PURPOSE.includes(key))).toEqual([]);
                const different = Object.keys(english).filter(key => variablesOf(String(texts[key])).join() !== variablesOf(english[key]).join());
                expect(different).toEqual([]);
                // A space at the start or at the end is always a sentence cut in pieces: the joiner is the code (joinSentences)
                expect(Object.entries(texts).filter(([key, text]) => !key.endsWith('.separator') && String(text) !== String(text).trim()).map(([key]) => key)).toEqual([]);
            });
        }
    }

    it('no text names a route of the API: a person does not know what it is (3.1.27)', () => {
        for (const { name, file } of FILES) {
            const naming = Object.entries(read(file('en'))).filter(([, text]) => /\b(GET|POST|PUT|PATCH|DELETE) \//.test(String(text))).map(([key]) => `${name}: ${key}`);
            expect(naming).toEqual([]);
        }
    });

    it('has no file of a language or an area Tenshi does not have (a typo in the name would never be read)', () => {
        const expected = TEXT_AREAS.flatMap(area => SUPPORTED_LANGUAGES.map(language => `${area}.${language}.json`)).sort();
        expect(fs.readdirSync(I18N_DIRECTORY).sort()).toEqual(expected);
        expect(fs.readdirSync(EMAILS).sort()).toEqual(SUPPORTED_LANGUAGES.map(language => `emailMessages.${language}.json`).sort());
        for (const area of TEXT_AREAS) expect(languagesWithFiles(area)).toEqual([...SUPPORTED_LANGUAGES]);
    });

    it('the subjects of the notices fit in the 100 characters of the table and the messages in 800, with room for a name', () => {
        for (const language of SUPPORTED_LANGUAGES) {
            const texts = textsOf('notices', language);
            const tooLong = Object.entries(texts).filter(([key, text]) => text.length > (key.endsWith('.subject') ? 80 : 600)).map(([key]) => key);
            expect({ language, tooLong }).toEqual({ language, tooLong: [] });
        }
    });
});

describe('the loader of the texts', () => {
    const config = ConfigManager.getInstance().getConfig();
    const before = config.SERVER.DEFAULT_LANGUAGE;
    let folder: string;
    let warn: jest.SpyInstance;

    beforeEach(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-texts-'));
        const save = (language: string, texts: Record<string, string>) => fs.writeFileSync(path.join(folder, `notices.${language}.json`), JSON.stringify(texts));
        save('en', { hello: 'Hello {name}', onlyEnglish: 'Only in English', bye: 'Bye' });
        save('es', { hello: 'Hola {name}', bye: 'Adiós' });
        save('ja', { hello: 'こんにちは、{name} さん', bye: '' });
        setTextsDirectoryForTests(folder);
        warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
        config.SERVER.DEFAULT_LANGUAGE = before;
        setTextsDirectoryForTests(null);
        warn.mockRestore();
        fs.rmSync(folder, { recursive: true, force: true });
    });

    it('answers the language with its variables; a variable that is not given is empty, never {name}', () => {
        const say = textsFor('notices');
        expect(say('ja', 'hello', { name: 'Ana' })).toBe('こんにちは、Ana さん');
        expect(say('es', 'hello')).toBe('Hola ');
        expect(warn).not.toHaveBeenCalled();
    });

    it('a text that is missing or empty comes from the default language, else from English, and the log says it once', () => {
        config.SERVER.DEFAULT_LANGUAGE = 'es';
        expect(translate('ja', 'notices', 'bye')).toBe('Adiós');
        expect(translate('ja', 'notices', 'bye')).toBe('Adiós');
        expect(translate('ja', 'notices', 'onlyEnglish')).toBe('Only in English');
        expect(warn.mock.calls.map(call => String(call[0]))).toEqual([
            expect.stringContaining('notices.ja.json has no text "bye": the one of es is used'),
            expect.stringContaining('notices.ja.json has no text "onlyEnglish": the one of en is used'),
        ]);
    });

    it('a language without its file reads the default one; a key no file has is an empty text, never the key', () => {
        expect(translate('zh-CN', 'notices', 'bye')).toBe('Bye');
        expect(translate('en', 'notices', 'nothing.here')).toBe('');
        expect(hasText('notices', 'nothing.here')).toBe(false);
        expect(hasText('notices', 'bye')).toBe(true);
        expect(String(warn.mock.calls[0][0])).toContain('notices.zh-CN.json cannot be read');
    });

    it('reads each file once', () => {
        const spy = jest.spyOn(fs, 'readFileSync');
        translate('es', 'notices', 'bye');
        translate('es', 'notices', 'hello');
        expect(spy.mock.calls.filter(call => String(call[0]).includes('notices.es.json'))).toHaveLength(1);
        spy.mockRestore();
    });
});
