import ConfigManager, { LEAD_ROUTES_WITHOUT_JWT, normalizeLeadsConfig } from '@TenshiJS/config/ConfigManager';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { topicOf } from '@TenshiJS/preferences/NoticeTopics';
import { LEAD_NOTICES, declareLeadNotices, leadNotice } from '@TenshiJS/builtin/leads/services/LeadNotices';
import { readLead, readLeadChange } from '@TenshiJS/builtin/leads/validations/LeadValidations';

const config = ConfigManager.getInstance().getConfig();

describe('leads: the form of the landing page', () => {
    it('keeps what the person wrote, without spaces around and with the email in lower case', () => {
        const { input, errors } = readLead({ kind: 'demo', email: ' Maria@Example.com ', name: ' Maria ', company: '', message: 'Hello', language: 'es', status: 'won', notes: 'x' });
        expect(errors).toEqual([]);
        // status and notes are of the team: nobody sends them from the landing page
        expect(input).toEqual({ kind: 'demo', email: 'maria@example.com', name: 'Maria', company: null, message: 'Hello', language: 'es' });
    });

    it('says every field that is wrong at once', () => {
        const { errors } = readLead({ kind: 'sale', email: 'not-an-email', name: 7, message: 'x'.repeat(2001) });
        expect(errors.map(error => [error.field, error.code])).toEqual([['email', 'format'], ['kind', 'invalid'], ['name', 'invalid'], ['message', 'too_long']]);
        expect(readLead(null).errors.map(error => [error.field, error.code])).toEqual([['email', 'required'], ['kind', 'invalid']]);
    });

    it('forgets a language Tenshi does not speak instead of refusing the form', () => {
        expect(readLead({ kind: 'waitlist', email: 'a@example.com', language: 'xx' })).toEqual({
            errors: [], input: expect.objectContaining({ kind: 'waitlist', language: null }),
        });
    });
});

describe('leads: what the team changes', () => {
    it('only the status and the notes', () => {
        expect(readLeadChange({ status: 'contacted', notes: ' Thursday ', email: 'other@example.com' })).toEqual({ change: { status: 'contacted', notes: 'Thursday' }, errors: [] });
        expect(readLeadChange({ notes: '' }).change).toEqual({ notes: null });
        expect(readLeadChange({}).change).toEqual({});
        expect(readLeadChange({ status: 'sold' }).errors).toEqual([expect.objectContaining({ field: 'status', code: 'invalid' })]);
    });
});

describe('leads: the configuration', () => {
    it('has a value for everything, and the form needs no account', () => {
        expect(normalizeLeadsConfig(undefined)).toEqual({ KEEP_DAYS: 365, RATE_LIMIT: { ENABLED: true, MAX_REQUESTS: 5, WINDOW_SECONDS: 600 } });
        expect(normalizeLeadsConfig({ KEEP_DAYS: 0 }).KEEP_DAYS).toBe(0);
        expect(normalizeLeadsConfig({ KEEP_DAYS: 'many' }).KEEP_DAYS).toBe(365);
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT).toEqual(expect.arrayContaining([...LEAD_ROUTES_WITHOUT_JWT]));
        // Only the form itself: the list of contacts always needs an account
        expect(LEAD_ROUTES_WITHOUT_JWT).toEqual(['/leads']);
        expect(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY).not.toEqual(expect.arrayContaining(['/leads']));
    });
});

describe('leads: the notices', () => {
    it('says it in every language, with the button to the contacts and nothing about the person', () => {
        for (const kind of ['demo', 'waitlist'] as const) {
            const notice = leadNotice(kind);
            expect(notice.code).toBe(LEAD_NOTICES[kind]);
            expect(notice.button?.url).toMatch(/\/platform\/leads$/);
            expect(notice.payload).toBeUndefined();
            for (const language of SUPPORTED_LANGUAGES) {
                expect(notice.texts[language].subject.length).toBeGreaterThan(5);
                expect(notice.texts[language].message).not.toMatch(/[{}@]/);
                expect(notice.button?.label[language]).toBeTruthy();
            }
        }
    });

    it('has a topic of its own, so each person chooses whether to receive them', () => {
        declareLeadNotices();
        expect(topicOf('LEAD_DEMO').key).toBe('leads');
        expect(topicOf('LEAD_WAITLIST').key).toBe('leads');
    });
});
