import path from 'path';
import ConfigManager, { normalizeAuthConfig, normalizeAuthSessions, normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { authAdvice } from '@TenshiJS/config/ConfigCheck';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { emailStatusOf } from '@TenshiJS/services/EmailServices/EmailDelivery';
import { availableEmailLanguages } from '@TenshiJS/utils/htmlTemplateUtils';
import { consumeNamedLimit } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { getMessage } from '@TenshiJS/utils/jsonUtils';
import { answerRuleError, RuleTable } from '@TenshiJS/errors/answerRuleError';
import { RuleError } from '@TenshiJS/errors/RuleError';

/*
    The settings of 2.1e without a database: AUTH.SESSIONS, AUTH.REQUIRE_EMAIL_CONFIRMATION, AUTH.REGISTRATION_ENABLED,
    AUTH.RESEND_CONFIRMATION and AUTH.EMAIL_CHANGE_TTL_MINUTES (defaults, bad values, clamps), what config check says about
    them, the list of the languages of the emails, a state lookup that fails, the named limits and the reason of a rule error.
*/

describe('AUTH.SESSIONS', () => {
    it('defaults to no limit and closing the oldest', () => {
        expect(normalizeAuthSessions(undefined)).toEqual({ MAX_PER_USER: 0, ON_LIMIT: 'close_oldest' });
        expect(normalizeAuthSessions(null)).toEqual({ MAX_PER_USER: 0, ON_LIMIT: 'close_oldest' });
        expect(normalizeAuthSessions({ MAX_PER_USER: 'many', ON_LIMIT: 'explode' })).toEqual({ MAX_PER_USER: 0, ON_LIMIT: 'close_oldest' });
    });

    it('takes a whole number from 1 up (as text too), caps it and ignores a negative one', () => {
        expect(normalizeAuthSessions({ MAX_PER_USER: 1 }).MAX_PER_USER).toBe(1);
        expect(normalizeAuthSessions({ MAX_PER_USER: '3', ON_LIMIT: 'refuse_new' })).toEqual({ MAX_PER_USER: 3, ON_LIMIT: 'refuse_new' });
        expect(normalizeAuthSessions({ MAX_PER_USER: 2.9 }).MAX_PER_USER).toBe(2);
        expect(normalizeAuthSessions({ MAX_PER_USER: 5000 }).MAX_PER_USER).toBe(1000);
        expect(normalizeAuthSessions({ MAX_PER_USER: -1 }).MAX_PER_USER).toBe(0);
        expect(normalizeAuthSessions({ MAX_PER_USER: 0 }).MAX_PER_USER).toBe(0);
    });
});

describe('the other keys of AUTH', () => {
    it('the defaults keep the behaviour of 2.0', () => {
        const auth = normalizeAuthConfig(undefined);
        expect(auth.REQUIRE_EMAIL_CONFIRMATION).toBe(true);
        expect(auth.REGISTRATION_ENABLED).toBe(true);
        expect(auth.EMAIL_CHANGE_TTL_MINUTES).toBe(60);
        expect(auth.RESEND_CONFIRMATION).toEqual({ MAX_PER_EMAIL: 3, MAX_PER_IP: 10, WINDOW_SECONDS: 3600 });
        expect(auth.SESSIONS).toEqual({ MAX_PER_USER: 0, ON_LIMIT: 'close_oldest' });
    });

    it('reads what the file says and keeps the numbers inside their limits', () => {
        const auth = normalizeAuthConfig({
            REQUIRE_EMAIL_CONFIRMATION: false, REGISTRATION_ENABLED: 'false', EMAIL_CHANGE_TTL_MINUTES: 1,
            RESEND_CONFIRMATION: { MAX_PER_EMAIL: 0, MAX_PER_IP: 999999, WINDOW_SECONDS: 'x' },
        });
        expect(auth.REQUIRE_EMAIL_CONFIRMATION).toBe(false);
        expect(auth.REGISTRATION_ENABLED).toBe(false);
        expect(auth.EMAIL_CHANGE_TTL_MINUTES).toBe(5);
        expect(auth.RESEND_CONFIRMATION).toEqual({ MAX_PER_EMAIL: 1, MAX_PER_IP: 10000, WINDOW_SECONDS: 3600 });
        expect(normalizeAuthConfig({ EMAIL_CHANGE_TTL_MINUTES: 99999 }).EMAIL_CHANGE_TTL_MINUTES).toBe(1440);
    });

    it('a whole config gets them, and EMAIL.OUTBOX_DIR and EMAIL.RESEND_WEBHOOK_SECRET have defaults', () => {
        const config = normalizeConfig({});
        expect(config.AUTH.SESSIONS.MAX_PER_USER).toBe(0);
        expect(config.EMAIL.OUTBOX_DIR).toBe('./.tenshi/outbox');
        expect(config.EMAIL.RESEND_WEBHOOK_SECRET).toBe('');
        expect(normalizeConfig({ EMAIL: { OUTBOX_DIR: '  ' } }).EMAIL.OUTBOX_DIR).toBe('./.tenshi/outbox');
        expect(normalizeConfig({ EMAIL: { OUTBOX_DIR: './mail' } }).EMAIL.OUTBOX_DIR).toBe('./mail');
        expect(normalizeConfig({ EMAIL: { PROVIDER: 'outbox' } }).EMAIL.PROVIDER).toBe('outbox');
    });
});

describe('what config check says', () => {
    const config = (auth: any) => ({ JWT: { REFRESH_TOKEN: { ROTATE: true } }, AUTH: normalizeAuthConfig({ LEGACY_GET_REFRESH: false, ...auth }) }) as any;

    it('warns about a production without the confirmation of the email, and about refuse_new with a limit', () => {
        expect(authAdvice(config({}), true)).toEqual([]);
        expect(authAdvice(config({ REQUIRE_EMAIL_CONFIRMATION: false }), true)).toEqual([expect.stringContaining('AUTH.REQUIRE_EMAIL_CONFIRMATION is false')]);
        // Only in production
        expect(authAdvice(config({ REQUIRE_EMAIL_CONFIRMATION: false }), false)).toEqual([]);
        expect(authAdvice(config({ SESSIONS: { MAX_PER_USER: 2, ON_LIMIT: 'refuse_new' } }), false)).toEqual([expect.stringContaining('refuse_new')]);
        // No limit: the policy has nothing to refuse
        expect(authAdvice(config({ SESSIONS: { MAX_PER_USER: 0, ON_LIMIT: 'refuse_new' } }), false)).toEqual([]);
        expect(authAdvice(config({ SESSIONS: { MAX_PER_USER: 2, ON_LIMIT: 'close_oldest' } }), true)).toEqual([]);
    });
});

describe('the pieces that must not break an email', () => {
    afterEach(() => jest.restoreAllMocks());

    it('the state lookup that fails answers null (and the email goes on); an unknown value is null too', async () => {
        const query = jest.fn()
            .mockRejectedValueOnce(new Error('the database went away'))
            .mockResolvedValueOnce([{ email_status: 'something-else' }])
            .mockResolvedValueOnce([]);
        jest.spyOn(Database, 'current').mockReturnValue({ isInitialized: true, query } as any);
        expect(await emailStatusOf('a@example.com')).toBeNull();
        expect(await emailStatusOf('a@example.com')).toBeNull();
        expect(await emailStatusOf('a@example.com')).toBeNull();
        // A data source that is not connected yet is not asked
        jest.spyOn(Database, 'current').mockReturnValue({ isInitialized: false, query } as any);
        expect(await emailStatusOf('a@example.com')).toBeNull();
        expect(query).toHaveBeenCalledTimes(3);
    });

    it('the languages of the emails are the files of the folder; a missing folder is an empty list', () => {
        expect(availableEmailLanguages()).toEqual(expect.arrayContaining(['en', 'es']));
        const config = ConfigManager.getInstance().getConfig();
        const original = config.URL_FILES.EMAIL_LANGUAGES_PATH;
        try {
            config.URL_FILES.EMAIL_LANGUAGES_PATH = path.join('..', 'no-such-folder');
            expect(availableEmailLanguages()).toEqual([]);
        } finally {
            config.URL_FILES.EMAIL_LANGUAGES_PATH = original;
        }
    });

    it('a named limit lets the first uses through and answers the seconds to wait when it is over', async () => {
        const name = `test-${Date.now()}`;
        expect(await consumeNamedLimit(name, 'key', 2, 60)).toBeNull();
        expect(await consumeNamedLimit(name, 'key', 2, 60)).toBeNull();
        const wait = await consumeNamedLimit(name, 'key', 2, 60);
        expect(wait).toBeGreaterThan(0);
        expect(wait).toBeLessThanOrEqual(60);
        // Another key has its own budget
        expect(await consumeNamedLimit(name, 'other', 2, 60)).toBeNull();
    });
});

describe('the reason of a rule error', () => {
    class DemoError extends RuleError<'a' | 'b'> {}
    const table: RuleTable = {
        errorClass: DemoError,
        codes: { a: { status: 'FORBIDDEN', key: 'ACCOUNT_SUSPENDED', reason: 'demo_reason' } },
        otherwise: { status: 'FORBIDDEN', key: 'ACCOUNT_SUSPENDED' },
    };
    const http: any = {
        messageOf: (key: string) => getMessage(key),
        dynamicError: (status: string, key: string) => ({ kind: 'key', status, key }),
        dynamicErrorMessageDirectly: (status: string, message: string, data?: unknown) => ({ kind: 'message', status, message, data }),
    };

    it('an entry with a reason answers data { reason } and the text of messages.json; one without answers as before', async () => {
        expect(await answerRuleError(http, new DemoError('a', 'x'), table)).toEqual({ kind: 'message', status: 'FORBIDDEN', message: getMessage('ACCOUNT_SUSPENDED'), data: { reason: 'demo_reason' } });
        expect(await answerRuleError(http, new DemoError('b', 'x'), table)).toEqual({ kind: 'key', status: 'FORBIDDEN', key: 'ACCOUNT_SUSPENDED' });
    });
});
