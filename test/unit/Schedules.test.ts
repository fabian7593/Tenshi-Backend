import { normalizeSchedulesConfig } from '@TenshiJS/config/ConfigManager';
import { CreditScope, chargeScope, holdInScope, withCreditScope } from '@TenshiJS/credits/CreditScope';
import { RunCapPauseError } from '@TenshiJS/ai/agents/RunBudget';
import { SUPPORTED_LANGUAGES } from '@TenshiJS/i18n/Languages';
import { textsFor } from '@TenshiJS/i18n/Texts';
import { ScheduleWhen, nextRun } from '@TenshiJS/schedules/ScheduleClock';
import { SCHEDULE_REASONS, registerScheduleKind, scheduleKind } from '@TenshiJS/schedules/ScheduleKinds';
import { readScheduleInput } from '@TenshiJS/builtin/schedules/dtos/ScheduleDTO';
import { companyPage, inAppUrl } from '@TenshiJS/services/EmailServices/EmailLinks';

/* 3.1.26: when a schedule runs, what its body may say, the cap of credits of a piece of work and the texts of its notices. */

const when = (over: Partial<ScheduleWhen> = {}): ScheduleWhen => ({ frequency: 'daily', days: [], time: '18:00', timeZone: 'America/Costa_Rica', ...over });
const next = (schedule: ScheduleWhen, after: string) => nextRun(schedule, new Date(after)).toISOString();

describe('the next time of a schedule', () => {
    it('every day at an hour of the clock of the person: today when it did not pass, else tomorrow', () => {
        // 18:00 in Costa Rica is 00:00 UTC of the next day
        expect(next(when(), '2026-12-15T20:00:00Z')).toBe('2026-12-16T00:00:00.000Z');
        expect(next(when(), '2026-12-16T00:00:00Z')).toBe('2026-12-17T00:00:00.000Z');
        expect(next(when({ timeZone: 'Asia/Tokyo', time: '06:30' }), '2026-12-15T20:00:00Z')).toBe('2026-12-15T21:30:00.000Z');
    });

    it('some days of the week, by the day of the person', () => {
        // 2026-12-15 is a Tuesday
        const days = when({ frequency: 'weekly', days: [1, 3, 5] });
        expect(next(days, '2026-12-15T20:00:00Z')).toBe('2026-12-17T00:00:00.000Z');
        expect(next(days, '2026-12-19T06:00:00Z')).toBe('2026-12-22T00:00:00.000Z');
        expect(next(when({ frequency: 'weekly', days: [7] }), '2026-12-15T20:00:00Z')).toBe('2026-12-21T00:00:00.000Z');
        expect(next(when({ frequency: 'weekly', days: [2] }), '2026-12-16T00:00:00Z')).toBe('2026-12-23T00:00:00.000Z');
    });

    it('a day of the month: the 31 is the last day of a shorter month, and it goes back to the 31 after', () => {
        const last = when({ frequency: 'monthly', days: [31], timeZone: 'UTC', time: '08:00' });
        expect(next(last, '2027-01-31T08:00:00Z')).toBe('2027-02-28T08:00:00.000Z');
        expect(next(last, '2027-02-28T08:00:00Z')).toBe('2027-03-31T08:00:00.000Z');
        expect(next(last, '2028-02-01T00:00:00Z')).toBe('2028-02-29T08:00:00.000Z');
        expect(next(when({ frequency: 'monthly', days: [1], timeZone: 'UTC', time: '00:00' }), '2026-12-01T00:00:00Z')).toBe('2027-01-01T00:00:00.000Z');
    });

    it('keeps the hour of the clock when the country changes the hour, also the one that does not exist', () => {
        const madrid = when({ timeZone: 'Europe/Madrid', time: '09:00' });
        expect(next(madrid, '2026-10-24T08:00:00Z')).toBe('2026-10-25T08:00:00.000Z');
        expect(next(madrid, '2026-10-23T08:00:00Z')).toBe('2026-10-24T07:00:00.000Z');
        // 02:30 of 29 March 2026 does not exist in Madrid: it runs once that day, and at 02:30 the next one
        const night = when({ timeZone: 'Europe/Madrid', time: '02:30' });
        const jump = nextRun(night, new Date('2026-03-28T12:00:00Z'));
        expect(jump.toISOString().slice(0, 10)).toBe('2026-03-29');
        expect(nextRun(night, jump).toISOString()).toBe('2026-03-30T00:30:00.000Z');
    });

    it('is always later than the moment it is asked for', () => {
        for (const schedule of [when(), when({ frequency: 'weekly', days: [1, 7] }), when({ frequency: 'monthly', days: [30] })]) {
            let at = new Date('2026-01-01T00:00:00Z');
            for (let i = 0; i < 400; i++) {
                const following = nextRun(schedule, at);
                expect(following.getTime()).toBeGreaterThan(at.getTime());
                at = following;
            }
        }
    });
});

describe('the body of a schedule', () => {
    const BODY = { kind: 'task', target_id: 'write-email', frequency: 'daily', time: '18:00', time_zone: 'America/Costa_Rica' };
    const errorOf = (body: Record<string, unknown>) => {
        try {
            readScheduleInput({ ...BODY, ...body });
        } catch (error: any) {
            return error.fieldErrors?.[0];
        }
        return null;
    };

    it('reads it, with what it does not say', () => {
        expect(readScheduleInput(BODY)).toEqual({
            kind: 'task', targetId: 'write-email', options: {}, when: { frequency: 'daily', days: [], time: '18:00', timeZone: 'America/Costa_Rica' }, maxCredits: null, email: true,
        });
        expect(readScheduleInput({ ...BODY, target_id: 7, frequency: 'weekly', days: [5, 1, 5], max_credits: 30, email: false })).toEqual(expect.objectContaining({
            targetId: '7', when: expect.objectContaining({ days: [1, 5] }), maxCredits: 30, email: false,
        }));
    });

    it('says what is wrong, field by field', () => {
        expect(errorOf({ frequency: 'hourly' })).toEqual(expect.objectContaining({ field: 'frequency', code: 'invalid' }));
        expect(errorOf({ time: '24:00' })).toEqual(expect.objectContaining({ field: 'time' }));
        expect(errorOf({ time: undefined })).toEqual(expect.objectContaining({ field: 'time', code: 'required' }));
        expect(errorOf({ time_zone: 'Mars/Olympus' })).toEqual(expect.objectContaining({ field: 'time_zone' }));
        expect(errorOf({ frequency: 'weekly' })).toEqual(expect.objectContaining({ field: 'days', code: 'required' }));
        expect(errorOf({ frequency: 'weekly', days: [0] })).toEqual(expect.objectContaining({ field: 'days', code: 'invalid' }));
        expect(errorOf({ frequency: 'monthly', days: [1, 15] })).toEqual(expect.objectContaining({ field: 'days' }));
        expect(errorOf({ frequency: 'monthly', days: [32] })).toEqual(expect.objectContaining({ field: 'days' }));
        expect(errorOf({ max_credits: 0 })).toEqual(expect.objectContaining({ field: 'max_credits' }));
        expect(errorOf({ options: [] })).toEqual(expect.objectContaining({ field: 'options' }));
        expect(errorOf({ target_id: '' })).toEqual(expect.objectContaining({ field: 'target_id', code: 'required' }));
        expect(errorOf({ email: 'yes' })).toEqual(expect.objectContaining({ field: 'email' }));
    });
});

describe('the cap of credits of a piece of work', () => {
    it('refuses the call that would pass it, counts what was charged, and does nothing outside', async () => {
        const scope: CreditScope = { cap: 10, used: 0, refused: false };
        await withCreditScope(scope, async () => {
            holdInScope(10);
            chargeScope(4);
            await Promise.resolve();
            holdInScope(6);
            expect(() => holdInScope(7)).toThrow(RunCapPauseError);
        });
        expect(scope).toEqual({ cap: 10, used: 4, refused: true });
        expect(() => holdInScope(1_000_000)).not.toThrow();
        const open: CreditScope = { cap: null, used: 0, refused: false };
        await withCreditScope(open, async () => { holdInScope(1_000_000); chargeScope(3); });
        expect(open).toEqual({ cap: null, used: 3, refused: false });
    });
});

describe('the parts of the module', () => {
    it('SCHEDULES: every key filled, inside its limits', () => {
        expect(normalizeSchedulesConfig(undefined)).toEqual({
            MAX_PERSON: 20, LATE_HOURS: 12, MAX_FAILURES: 3, EMAIL_FILES: true, HISTORY_DAYS: 90, RATE_LIMIT: { ENABLED: true, MAX_REQUESTS: 10, WINDOW_SECONDS: 60 },
        });
        expect(normalizeSchedulesConfig({ MAX_PERSON: 9999, HISTORY_DAYS: 0, EMAIL_FILES: false, MAX_FAILURES: 0.4 })).toEqual(expect.objectContaining({
            MAX_PERSON: 200, HISTORY_DAYS: 0, EMAIL_FILES: false, MAX_FAILURES: 1,
        }));
    });

    it('a kind of the SaaS is registered by its name', () => {
        const kind = { kind: 'stock-count', spends: false, files: [], isOn: () => true, check: jest.fn(), run: jest.fn() };
        registerScheduleKind(kind);
        expect(scheduleKind('stock-count')).toBe(kind);
        expect(scheduleKind('nothing')).toBeNull();
        expect(() => registerScheduleKind({ ...kind, kind: 'Stock count' })).toThrow('not a valid name');
    });

    it('why a time did not end well is said in every language', () => {
        const say = textsFor('notices');
        for (const language of SUPPORTED_LANGUAGES) {
            for (const reason of SCHEDULE_REASONS) expect(say(language, `schedule.why.${reason}`)).not.toContain('schedule.');
            expect(say(language, 'schedule.off.message', { what: 'X', why: 'Y' })).not.toMatch(/[{}]/);
        }
    });

    it('the button of a notice goes through the page that opens the right company', () => {
        expect(inAppUrl(companyPage('/ai/chat/1?a=b', 'org-1'))).toBe('/open?company=org-1&to=/ai/chat/1%3Fa%3Db');
        expect(inAppUrl(companyPage('/reports/7', null))).toBe('/reports/7');
    });
});
