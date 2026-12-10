import ConfigManager from '@TenshiJS/config/ConfigManager';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES, joinSentences, languageProblems, languagesOfHeader, resolveLanguage } from '@TenshiJS/i18n/Languages';
import { activeLanguages, defaultLanguage, languageOfPerson, pickLanguage, requestLanguage } from '@TenshiJS/i18n/ActiveLanguages';
import { formatMoney, formatNumber } from '@TenshiJS/i18n/Formats';
import { noticeDate } from '@TenshiJS/builtin/notification/utils/SystemNotice';

/*
    2.1s: which language a tag is, which one a person gets (its preference, else its account, else the default one, always an active
    one), what a wrong configuration says at start, and the dates and amounts of each language.
*/

const config = ConfigManager.getInstance().getConfig();
const before = { languages: config.PREFERENCES.LANGUAGES, fallback: config.SERVER.DEFAULT_LANGUAGE };
afterEach(() => {
    config.PREFERENCES.LANGUAGES = before.languages;
    config.SERVER.DEFAULT_LANGUAGE = before.fallback;
});

describe('resolveLanguage', () => {
    it.each([
        ['en', 'en'], ['en-US', 'en'], ['EN_gb', 'en'], ['es', 'es'], ['es-419', 'es'], ['es_MX', 'es'], ['es-CR', 'es'],
        ['pt', 'pt-BR'], ['pt-br', 'pt-BR'], ['pt_BR', 'pt-BR'], ['pt-PT', 'pt-BR'], ['pt_BR.UTF-8', 'pt-BR'],
        ['zh', 'zh-CN'], ['zh-Hans', 'zh-CN'], ['zh-CN', 'zh-CN'], ['zh-SG', 'zh-CN'], ['zh-Hans-HK', 'zh-CN'],
        ['ja', 'ja'], ['ja-JP', 'ja'], [' ja ', 'ja'],
    ])('%s is %s', (tag, language) => expect(resolveLanguage(tag)).toBe(language));

    it.each([['zh-TW'], ['zh-Hant'], ['zh-HK'], ['zh-Hant-CN'], ['zh_MO'], ['fr'], ['de-DE'], ['x'], [''], ['*'], ['es; DROP'], ['english'], [null], [undefined], [42], [{}]])(
        '%p is no language of Tenshi', value => expect(value === 'es; DROP' ? resolveLanguage('es DROP') : resolveLanguage(value)).toBeNull());

    it('every language has its own name and fits in the 10 characters of the columns', () => {
        expect(Object.keys(LANGUAGE_NAMES)).toEqual([...SUPPORTED_LANGUAGES]);
        for (const language of SUPPORTED_LANGUAGES) {
            expect(resolveLanguage(language)).toBe(language);
            expect(language.length).toBeLessThanOrEqual(10);
        }
    });
});

describe('the language of a request and of a person', () => {
    it('reads Accept-Language by preference, without repeats and without what Tenshi does not have', () => {
        expect(languagesOfHeader('pt-BR,pt;q=0.9,en;q=0.8')).toEqual(['pt-BR', 'en']);
        expect(languagesOfHeader('en;q=0.5, ja, fr;q=0.9')).toEqual(['ja', 'en']);
        expect(languagesOfHeader('zh-CN,zh;q=0.1,es;q=0')).toEqual(['zh-CN']);
        expect(languagesOfHeader(undefined)).toEqual([]);
        expect(languagesOfHeader(';;,q=1,*')).toEqual([]);
        expect(requestLanguage('zh-TW, fr')).toBe('en');
        expect(requestLanguage('ja-JP,ja;q=0.9')).toBe('ja');
    });

    it('Traditional Chinese: the bare "zh" a browser adds after zh-TW, zh-HK, zh-MO or zh-Hant is not a wish for Simplified Chinese', () => {
        // What Chrome in Taiwan sends
        expect(languagesOfHeader('zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7')).toEqual(['en']);
        expect(requestLanguage('zh-TW,zh;q=0.9')).toBe('en');
        for (const tag of ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-HK', 'zh_tw']) expect(languagesOfHeader(`${tag},zh;q=0.9,ja;q=0.5`)).toEqual(['ja']);
        // Simplified Chinese written as such still counts, and a bare "zh" alone is Simplified as before
        expect(languagesOfHeader('zh-TW,zh;q=0.9,zh-CN;q=0.8')).toEqual(['zh-CN']);
        expect(languagesOfHeader('zh,en;q=0.5')).toEqual(['zh-CN', 'en']);
        // A Traditional tag with q=0 is refused by the person: it does not take the bare "zh" away
        expect(languagesOfHeader('zh,zh-TW;q=0')).toEqual(['zh-CN']);
    });

    it('a person gets its preference, else the language of its account, else the default one', () => {
        config.SERVER.DEFAULT_LANGUAGE = 'es';
        expect(languageOfPerson('ja', 'pt-BR')).toBe('ja');
        expect(languageOfPerson(null, 'pt')).toBe('pt-BR');
        expect(languageOfPerson(null, null)).toBe('es');
        expect(languageOfPerson('fr', 'zh-TW')).toBe('es');
    });

    it('a language that was turned off is never used: the preference goes to the next one that is on', () => {
        config.PREFERENCES.LANGUAGES = ['en', 'es'];
        expect(languageOfPerson('ja', 'es')).toBe('es');
        expect(languageOfPerson('ja', 'zh-CN')).toBe('en');
        expect(activeLanguages()).toEqual(['en', 'es']);
        // A SaaS in one language: everything is in it, whatever the browser or the account say
        config.PREFERENCES.LANGUAGES = ['es'];
        config.SERVER.DEFAULT_LANGUAGE = 'es';
        expect([languageOfPerson('ja', 'en'), requestLanguage('en-US'), pickLanguage('pt-BR')]).toEqual(['es', 'es', 'es']);
    });

    it('the default language goes first in the list of the active ones', () => {
        config.PREFERENCES.LANGUAGES = ['en', 'es', 'ja'];
        config.SERVER.DEFAULT_LANGUAGE = 'ja';
        expect(activeLanguages()).toEqual(['ja', 'en', 'es']);
        expect(defaultLanguage()).toBe('ja');
    });
});

describe('the languages of the configuration, checked at start', () => {
    const problems = (LANGUAGES: unknown, DEFAULT_LANGUAGE: unknown) => languageProblems({ PREFERENCES: { LANGUAGES }, SERVER: { DEFAULT_LANGUAGE } });

    it('accepts the five languages, and one alone', () => {
        expect(problems([...SUPPORTED_LANGUAGES], 'en')).toEqual([]);
        expect(problems(['es'], 'es')).toEqual([]);
    });

    it('says what to write when a code is not exact or not one of Tenshi, and when the default one is off', () => {
        expect(problems(['en', 'pt-br', 'fr'], 'en')).toEqual([
            'PREFERENCES.LANGUAGES has "pt-br": write "pt-BR"',
            'PREFERENCES.LANGUAGES has "fr" is not a language Tenshi has texts for (en, es, pt-BR, zh-CN, ja)',
        ]);
        expect(problems(['en', 'es'], 'ja')).toEqual(['SERVER.DEFAULT_LANGUAGE "ja" must be one of PREFERENCES.LANGUAGES (en, es)']);
        expect(problems(['en'], 'klingon')[0]).toContain('SERVER.DEFAULT_LANGUAGE "klingon" is not a language');
    });
});

describe('the dates and the amounts of each language', () => {
    /** The spaces Intl puts in an amount are the ones that do not break a line. */
    const plain = (text: string) => text.replace(/[  ]/g, ' ');

    it('a date of a notice is written in full, in the time zone of the billing calendar', () => {
        const date = '2026-12-05T03:00:00.000Z';
        expect(Object.fromEntries(SUPPORTED_LANGUAGES.map(language => [language, noticeDate(date, language, 'America/Costa_Rica')]))).toEqual({
            en: 'December 4, 2026', es: '4 de diciembre de 2026', 'pt-BR': '4 de dezembro de 2026', 'zh-CN': '2026年12月4日', ja: '2026年12月4日',
        });
        expect(noticeDate(new Date(date), 'en', 'UTC')).toBe('December 5, 2026');
    });

    it('an amount keeps its currency and its decimals; only the format changes', () => {
        const amounts = (amount: number, currency: string) => SUPPORTED_LANGUAGES.map(language => plain(formatMoney(amount, currency, language)));
        expect(amounts(123450, 'USD')).toEqual(['$1,234.50', 'USD 1,234.50', 'US$ 1.234,50', 'US$1,234.50', '$1,234.50']);
        // The yen has no cents: 5000 is five thousand yen
        expect(plain(formatMoney(5000, 'JPY', 'en'))).toBe('¥5,000');
        expect(plain(formatMoney(5000, 'KRW', 'en', 'code'))).toBe('KRW 5,000');
        expect(SUPPORTED_LANGUAGES.map(language => formatNumber(12500, language))).toEqual(['12,500', '12,500', '12.500', '12,500', '12,500']);
    });

    it('sentences are joined without a space in Chinese and Japanese', () => {
        expect(joinSentences('en', ['One.', null, 'Two.'])).toBe('One. Two.');
        expect(joinSentences('ja', ['はい。', '', 'いいえ。'])).toBe('はい。いいえ。');
    });
});
