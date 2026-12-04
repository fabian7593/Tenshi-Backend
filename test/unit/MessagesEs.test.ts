import fs from 'fs';
import path from 'path';
import { getMessage, messageLanguageOf } from '@TenshiJS/utils/jsonUtils';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { fakeResponse } from '../support/http';

/*
    The messages in Spanish (tenshi/data/json/messages.es.json): only keys that exist in messages.json, the language comes
    from Accept-Language, and a key without a translation answers in English.
*/

const DIR = path.resolve(__dirname, '../../tenshi/data/json');
const english: Record<string, string> = JSON.parse(fs.readFileSync(path.join(DIR, 'messages.json'), 'utf8'));
const spanish: Record<string, string> = JSON.parse(fs.readFileSync(path.join(DIR, 'messages.es.json'), 'utf8'));

describe('the messages in Spanish', () => {
    it('every translated key exists in messages.json and has a text', () => {
        expect(Object.keys(spanish).filter(key => !(key in english))).toEqual([]);
        expect(Object.entries(spanish).filter(([, text]) => typeof text !== 'string' || text.trim() === '').map(([key]) => key)).toEqual([]);
    });

    it('a Spanish text keeps the placeholders and the codes of its English text', () => {
        for (const [key, text] of Object.entries(spanish)) {
            const tokens = (value: string) => (value.match(/\{\{?\w+\}?\}|`[^`]+`|\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).sort();
            expect({ key, tokens: tokens(text) }).toEqual({ key, tokens: tokens(english[key]) });
        }
    });

    it('the language is the first one of Accept-Language: es gives Spanish, anything else English', () => {
        expect(['es', 'es-CR,es;q=0.9,en;q=0.8', 'ES-mx', 'es;q=1'].map(messageLanguageOf)).toEqual(['es', 'es', 'es', 'es']);
        expect(['en-US,es;q=0.5', 'fr', '', undefined, 'esperanto'].map(messageLanguageOf)).toEqual(['en', 'en', 'en', 'en', 'en']);
        expect(messageLanguageOf(['es-AR'])).toBe('es');
    });

    it('getMessage answers Spanish only when asked and when the key has a translation', () => {
        const key = Object.keys(spanish)[0];
        expect(getMessage(key)).toBe(english[key]);
        expect(getMessage(key, 'es')).toBe(spanish[key]);
        const untranslated = Object.keys(english).find(name => !(name in spanish)) as string;
        expect(getMessage(untranslated, 'es')).toBe(english[untranslated]);
    });

    it('HttpAction answers in the language of the request', () => {
        const key = Object.keys(spanish)[0];
        const ask = (language: string | undefined) => {
            const res: any = fakeResponse();
            res.req = { headers: language ? { 'accept-language': language } : {} };
            new HttpAction(res).successAction(null, key);
            return res.body.info;
        };
        expect(ask('es-CR')).toBe(spanish[key]);
        expect(ask('en')).toBe(english[key]);
        expect(ask(undefined)).toBe(english[key]);
    });
});
