import ConfigManager from '@TenshiJS/config/ConfigManager';
import { AnnouncementRuleError, readAudience, readTexts, textFor } from '@TenshiJS/builtin/email/services/AnnouncementService';
import { LogSearchError, logLevelOf, readLogDate, readLogLevel } from '@TenshiJS/builtin/log/services/LogSearchService';
import { describeFeatureFlags } from '@TenshiJS/features/FeatureFlagCatalog';
import { normalizeFeatureFlags } from '@TenshiJS/config/ConfigManager';

/*
    Phase 4, steps 6 and 7 without a database: the texts and the audience of an announcement, the language each person reads,
    the level of a log line, the dates of the search of the logs and the description of the feature flags.
*/

const config = ConfigManager.getInstance().getConfig();

describe('announcements: what a body may say', () => {
    const languages = config.PREFERENCES.LANGUAGES;
    const tenancy = config.TENANCY.MODE;
    beforeAll(() => { config.PREFERENCES.LANGUAGES = ['en', 'es']; });
    afterAll(() => { config.PREFERENCES.LANGUAGES = languages; config.TENANCY.MODE = tenancy; });

    it('keeps one text per language that is on, trimmed', () => {
        expect(readTexts({ en: { subject: ' News ', body: ' Reports by week. ' }, es: { subject: 'Novedades', body: 'Reportes.' } }))
            .toEqual({ en: { subject: 'News', body: 'Reports by week.' }, es: { subject: 'Novedades', body: 'Reportes.' } });
    });

    it.each([
        ['no text', {}],
        ['not an object', 'News'],
        ['a language that is not on', { ja: { subject: 'x', body: 'y' } }],
        ['a language that does not exist', { xx: { subject: 'x', body: 'y' } }],
        ['an empty subject', { en: { subject: ' ', body: 'y' } }],
        ['no body', { en: { subject: 'x' } }],
        ['a subject too long', { en: { subject: 'x'.repeat(151), body: 'y' } }],
    ])('refuses %s', (_name, raw) => {
        expect(() => readTexts(raw)).toThrow(AnnouncementRuleError);
    });

    it('reads the audience: everyone without ids, the companies only with companies', () => {
        expect(readAudience({ kind: 'everyone', ids: ['x'] })).toEqual({ kind: 'everyone', ids: [] });
        config.TENANCY.MODE = 'single';
        expect(() => readAudience({ kind: 'companies', ids: ['a'] })).toThrow(AnnouncementRuleError);
        config.TENANCY.MODE = 'multi';
        expect(readAudience({ kind: 'companies', ids: ['a', 'a', ' b ', 3] })).toEqual({ kind: 'companies', ids: ['a', 'b'] });
        expect(() => readAudience({ kind: 'companies', ids: [] })).toThrow(AnnouncementRuleError);
        expect(() => readAudience({ kind: 'nobody' })).toThrow(AnnouncementRuleError);
        expect(() => readAudience(null)).toThrow(AnnouncementRuleError);
    });

    it('a person reads their language, else the default one, else the first one written', () => {
        const both = { en: { subject: 'News', body: 'b' }, es: { subject: 'Novedades', body: 'c' } };
        expect(textFor(both, 'es').language).toBe('es');
        expect(textFor(both, 'ja').language).toBe('en');
        expect(textFor({ es: { subject: 'Novedades', body: 'c' } }, 'ja').language).toBe('es');
    });
});

describe('logs: the level of a line and the dates of the search', () => {
    it.each([
        [{ type: 'ERROR', https: null }, 'error'],
        [{ type: 'SUCCESS', https: 500 }, 'error'],
        [{ type: 'SERVICE_UNAVAILABLE', https: null }, 'error'],
        [{ type: 'UNAUTHORIZED', https: 401 }, 'warning'],
        [{ type: 'WARN', https: null }, 'warning'],
        [{ type: null, https: 404 }, 'warning'],
        [{ type: 'SUCCESS', https: 200 }, 'info'],
        [{ type: 'LoginTracking', https: null }, 'info'],
        [{ type: null, https: null }, 'info'],
    ])('%j is %s', (row, level) => {
        expect(logLevelOf(row)).toBe(level);
    });

    it('a day is the whole day; a moment stays; anything else is refused', () => {
        expect(readLogDate('2026-12-20', false)?.toISOString()).toBe('2026-12-20T00:00:00.000Z');
        expect(readLogDate('2026-12-20', true)?.toISOString()).toBe('2026-12-20T23:59:59.999Z');
        expect(readLogDate('2026-12-20T10:00:00Z', true)?.toISOString()).toBe('2026-12-20T10:00:00.000Z');
        expect(readLogDate('', false)).toBeNull();
        expect(() => readLogDate('yesterday', false)).toThrow(LogSearchError);
        expect(readLogLevel('warning')).toBe('warning');
        expect(readLogLevel(undefined)).toBeNull();
        expect(() => readLogLevel('debug')).toThrow(LogSearchError);
    });
});

describe('feature flags described for people', () => {
    const flags = normalizeFeatureFlags({
        new_dashboard: { ENABLED: true, PERCENTAGE: 20, DESCRIPTION: 'The new dashboard' },
        beta_reports: { ENABLED: false, ROLES: ['admin'] },
        everybody: true,
        some_people: { ENABLED: true, USERS: ['id-1', 'id-2'], ROLES: ['admin'] },
        branding: { ENABLED: true, PERCENTAGE: 0 },
    });
    const plans = [{ code: 'pro', name: 'Pro', features: ['branding', 'exports'] }];
    const described = describeFeatureFlags(flags, plans, code => (code === 'admin' ? 'Administrator' : code));
    const byName = Object.fromEntries(described.map(flag => [flag.name, flag]));

    it('says who gets each flag, the plans included', () => {
        expect(described.map(flag => flag.name)).toEqual(['beta_reports', 'branding', 'everybody', 'exports', 'new_dashboard', 'some_people']);
        expect(byName.new_dashboard).toMatchObject({ reach: 'some', percentage: 20, description: 'The new dashboard', plans: [] });
        expect(byName.beta_reports).toMatchObject({ reach: 'off' });
        expect(byName.everybody).toMatchObject({ reach: 'everyone' });
        expect(byName.branding).toMatchObject({ reach: 'some', percentage: 0, plans: [{ code: 'pro', name: 'Pro' }] });
        expect(byName.new_dashboard.label).toBeNull();
        // A feature of a plan that FEATURE_FLAGS does not name: only that plan
        expect(byName.exports).toMatchObject({ reach: 'plans_only', plans: [{ code: 'pro', name: 'Pro' }] });
    });

    it('says the name and the description in the language of the person, when the project gave them', () => {
        const own = normalizeFeatureFlags({
            a: { ENABLED: true, NAME: { en: 'New board', es: 'Tablero nuevo' }, DESCRIPTION: { es: 'Más rápido', fr: 7 } },
            b: { ENABLED: true, NAME: 'Only one', DESCRIPTION: 12 },
        });
        const say = (language: string) => describeFeatureFlags(own, [], code => code, language).map(flag => [flag.label, flag.description]);
        expect(say('es')).toEqual([['Tablero nuevo', 'Más rápido'], ['Only one', '']]);
        expect(say('ja')).toEqual([['New board', 'Más rápido'], ['Only one', '']]);
    });

    it('names the roles and counts the people, never their ids', () => {
        expect(byName.some_people).toMatchObject({ reach: 'some', roles: [{ code: 'admin', name: 'Administrator' }], people: 2 });
        expect(JSON.stringify(described)).not.toContain('id-1');
    });
});
