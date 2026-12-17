import ConfigManager from '@TenshiJS/config/ConfigManager';
import { editableTranslations, mergeTranslations, parseTranslations, storedTranslations, textIn, translationsAfter, translationsChange } from '@TenshiJS/i18n/Translations';
import { declareCreditAction, declaredCreditActions, forgetCreditActionForTests } from '@TenshiJS/credits/CreditActions';
import { packToResponse } from '@TenshiJS/builtin/credits/dtos/CreditPackDTO';
import { entryToResponse } from '@TenshiJS/builtin/credits/dtos/CreditDTO';
import { parseActionPriceBody, parsePackBody } from '@TenshiJS/builtin/credits/validations/CreditValidations';
import { parsePlanBody } from '@TenshiJS/builtin/billing/validations/PlanValidations';

/*
    2.1r.2: the texts a SaaS writes (plans, packs, actions) in each language: which one a person reads, and what a form may send.
*/

const LIMITS = { name: 150, description: 500 };
const config = ConfigManager.getInstance().getConfig();
const before = config.PREFERENCES.LANGUAGES;
beforeEach(() => { config.PREFERENCES.LANGUAGES = ['en', 'es', 'ja']; });
afterAll(() => { config.PREFERENCES.LANGUAGES = before; });

const plan = {
    name: 'Team', description: 'For growing companies',
    translations: { es: { name: 'Equipo', description: 'Para empresas que crecen' }, ja: { name: 'チーム' }, 'pt-BR': { name: 'Equipe', description: 'Para empresas' } },
};

describe('the text a person reads (textIn)', () => {
    it('the exact language', () => {
        expect(textIn(plan, 'es')).toEqual({ name: 'Equipo', description: 'Para empresas que crecen' });
    });

    it('one of the two is missing: that one is the original', () => {
        expect(textIn(plan, 'ja')).toEqual({ name: 'チーム', description: 'For growing companies' });
        expect(textIn({ ...plan, translations: { es: { description: 'Solo esto' } } }, 'es')).toEqual({ name: 'Team', description: 'Solo esto' });
    });

    it('no version in that language, or none at all: the original, never a third language', () => {
        expect(textIn(plan, 'en')).toEqual({ name: 'Team', description: 'For growing companies' });
        expect(textIn({ name: 'Solo', description: null, translations: null }, 'es')).toEqual({ name: 'Solo', description: null });
        expect(textIn({ name: 'Solo' }, 'ja')).toEqual({ name: 'Solo', description: null });
        expect(textIn(plan, null)).toEqual({ name: 'Team', description: 'For growing companies' });
    });

    it('a language that is off: the original; the editor does not see it, and it comes back when it is on', () => {
        expect(textIn(plan, 'pt-BR')).toEqual({ name: 'Team', description: 'For growing companies' });
        expect(Object.keys(editableTranslations(plan))).toEqual(['es', 'ja']);
        config.PREFERENCES.LANGUAGES = ['en', 'pt-BR'];
        expect(textIn(plan, 'pt-BR').name).toBe('Equipe');
        expect(editableTranslations(plan)).toEqual({ 'pt-BR': plan.translations['pt-BR'] });
        expect(editableTranslations({ translations: null })).toEqual({});
    });

    it('reads the column as an object or as a text, and a broken one as nothing', () => {
        expect(parseTranslations('{"es":{"name":"Equipo"}}')).toEqual({ es: { name: 'Equipo' } });
        expect(parseTranslations({ es: { name: 'Equipo', description: '', other: 'x' }, xx: { name: 'No' }, ja: 'no', en: {} })).toEqual({ es: { name: 'Equipo' } });
        for (const broken of ['{oops', '"text"', '[1]', null, undefined, 7, []]) expect(parseTranslations(broken)).toEqual({});
    });
});

describe('what a form may send (translationsChange)', () => {
    const errorsOf = (value: unknown, limits = LIMITS) => translationsChange(value, limits).errors;

    it('accepts one of the two texts, trims them, and reads an empty text as "remove it"', () => {
        expect(translationsChange({ es: { name: '  Equipo ' }, ja: { description: '', name: null } }, LIMITS))
            .toEqual({ change: { es: { name: 'Equipo' }, ja: { description: null, name: null } }, errors: [] });
        expect(translationsChange({ es: null }, LIMITS)).toEqual({ change: { es: null }, errors: [] });
        expect(translationsChange(null, LIMITS)).toEqual({ change: null, errors: [] });
        expect(translationsChange(undefined, LIMITS)).toEqual({ change: undefined, errors: [] });
    });

    it('refuses a language that is off or unknown, with the ones that are on', () => {
        const language = { reason: 'language', allowed: 'en, es, ja' };
        expect(errorsOf({ 'pt-BR': { name: 'Equipe' }, klingon: { name: 'x' }, es: { name: 'Equipo' } })).toEqual([
            { field: 'translations.pt-BR', code: 'invalid', params: language }, { field: 'translations.klingon', code: 'invalid', params: language }]);
    });

    it('refuses a key it does not have, a text that is too long and a value that is not a text', () => {
        expect(errorsOf({ es: { name: 'x'.repeat(151), description: 'x'.repeat(501), title: 'no' }, ja: { name: 7 } })).toEqual([
            { field: 'translations.es.name', code: 'too_long', params: { max: 150 } },
            { field: 'translations.es.description', code: 'too_long', params: { max: 500 } },
            { field: 'translations.es.title', code: 'invalid', params: { reason: 'unknown_field', allowed: 'name, description' } },
            { field: 'translations.ja.name', code: 'invalid' },
        ]);
        expect(errorsOf({ es: { name: 'x'.repeat(150), description: 'x'.repeat(500) } })).toEqual([]);
        expect(errorsOf({ es: { description: 'no' } }, { name: 150 } as any)).toEqual([
            { field: 'translations.es.description', code: 'invalid', params: { reason: 'unknown_field', allowed: 'name' } }]);
        for (const wrong of ['es', [], 3, true]) expect(errorsOf(wrong)).toEqual([{ field: 'translations', code: 'invalid' }]);
        expect(errorsOf({ es: 'Equipo' })).toEqual([{ field: 'translations.es', code: 'invalid' }]);
    });

    it('changes only what was sent; the languages that are off stay', () => {
        const after = mergeTranslations(plan.translations, { es: { description: null }, ja: null, en: { name: 'Team!' } });
        expect(after).toEqual({ es: { name: 'Equipo' }, 'pt-BR': plan.translations['pt-BR'], en: { name: 'Team!' } });
        expect(mergeTranslations(after, { es: { name: null } })).toEqual({ 'pt-BR': plan.translations['pt-BR'], en: { name: 'Team!' } });
        expect(mergeTranslations(plan.translations, null)).toEqual({});
        expect(plan.translations.es.description).toBe('Para empresas que crecen');
    });

    it('the column is null when nothing is left, and the same when nothing was sent', () => {
        expect(storedTranslations({})).toBeNull();
        expect(translationsAfter('{"es":{"name":"Equipo"}}', undefined)).toEqual({ es: { name: 'Equipo' } });
        expect(translationsAfter({ es: { name: 'Equipo' } }, { es: null })).toBeNull();
        expect(translationsAfter(null, { es: { name: 'Equipo' } })).toEqual({ es: { name: 'Equipo' } });
    });
});

describe('the same rule in the plans, the packs and the actions', () => {
    const fieldsOf = (work: () => unknown): unknown => {
        try { work(); } catch (error) { return (error as { fieldErrors?: unknown }).fieldErrors; }
        return null;
    };

    it('the body of a plan, of a pack (only the name) and of an action', () => {
        expect(parsePlanBody({ translations: { es: { name: 'Equipo' } } }, false).translations).toEqual({ es: { name: 'Equipo' } });
        expect(fieldsOf(() => parsePlanBody({ translations: { fr: { name: 'x' } } }, false))).toEqual([expect.objectContaining({ field: 'translations.fr' })]);
        expect(parsePackBody({ translations: { es: { name: '' } } }, false)).toEqual({ translations: { es: { name: null } } });
        expect(fieldsOf(() => parsePackBody({ translations: { es: { description: 'x' } } }, false))).toEqual([expect.objectContaining({ field: 'translations.es.description' })]);
        expect(parseActionPriceBody({ translations: null })).toEqual({ translations: null });
        expect(fieldsOf(() => parseActionPriceBody({ translations: { es: { name: 5 } } }))).toEqual([{ field: 'translations.es.name', code: 'invalid' }]);
    });

    it('a pack on sale has the name in the language of the person, without the list of translations', () => {
        const pack: any = { id: 1, name: 'Small', translations: { es: { name: 'Pequeño' } }, credits: 100, price: 700, currency: 'USD', is_active: true, sort_order: 0 };
        expect(packToResponse(pack, 'es')).toEqual(expect.objectContaining({ name: 'Pequeño', credits: 100 }));
        expect(packToResponse(pack, 'ja').name).toBe('Small');
        expect(packToResponse(pack, 'es')).not.toHaveProperty('translations');
    });

    it('the history names the charge of an action in the language of the person; anything else stays as it was written', () => {
        const names = new Map([['product_description', 'Escribir la descripción de un producto']]);
        const row = (extra: object): any => ({ id: 1, type: 'consume', amount: -5, balance_after: 5, reserved_after: 0, reason: 'Write a product description', reference: 'action:product_description', ...extra });
        expect(entryToResponse(row({}), names).reason).toBe('Escribir la descripción de un producto');
        expect(entryToResponse(row({})).reason).toBe('Write a product description');
        expect(entryToResponse(row({ reference: 'action:other' }), names).reason).toBe('Write a product description');
        expect(entryToResponse(row({ type: 'adjust', reason: 'goodwill', reference: null }), names).reason).toBe('goodwill');
    });

    it('declareCreditAction takes the texts of each language, and stops the start with a wrong one', () => {
        const base = { code: 'unit_translated', credits: 1, name: 'Do it' };
        declareCreditAction({ ...base, translations: { es: { name: 'Hazlo' }, 'pt-BR': { name: 'Faça' } } });
        expect(declaredCreditActions().find(action => action.code === base.code)?.translations).toEqual({ es: { name: 'Hazlo' }, 'pt-BR': { name: 'Faça' } });
        forgetCreditActionForTests(base.code);
        expect(() => declareCreditAction({ ...base, translations: { fr: { name: 'x' } } as any })).toThrow(/translations.fr is not a language/);
        expect(() => declareCreditAction({ ...base, translations: { es: { name: 'x'.repeat(151) } } })).toThrow(/translations.es.name is too long/);
    });
});
