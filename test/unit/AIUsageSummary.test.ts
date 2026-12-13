import { dayOf, nextDay, parseDay, readUsageSummaryQuery } from '@TenshiJS/builtin/ai/dtos/AIRequestDTO';
import { aiConfigProblems } from '@TenshiJS/ai/AIConfig';
import { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';

/*
    3.1.1: the query of GET /ai/usage/summary and the choice AI.USAGE.CUSTOMERS_SEE. No database:
    the reading of the query is a pure function, with the day of "today" fixed by the test.
*/

const TODAY = new Date(2026, 11, 13, 15, 30);

describe('The query of the AI usage summary', () => {
    it('is my own usage of this month by day when it says nothing', () => {
        expect(readUsageSummaryQuery({}, TODAY)).toEqual({ scope: 'mine', group: 'day', from: '2026-12-01', to: '2026-12-13', userId: null });
    });

    it('reads the scope, the group, the period and one person', () => {
        expect(readUsageSummaryQuery({ scope: 'organization', group_by: 'user', from: '2026-11-01', to: '2026-11-30', user_id: ' u-1 ' }, TODAY))
            .toEqual({ scope: 'organization', group: 'user', from: '2026-11-01', to: '2026-11-30', userId: 'u-1' });
    });

    it('refuses a scope or a group that is not in the list, with the field and the list', () => {
        expect(() => readUsageSummaryQuery({ scope: 'everybody' }, TODAY)).toThrow(expect.objectContaining({
            status: 'VALIDATIONS', fieldErrors: [expect.objectContaining({ field: 'scope', code: 'invalid' })],
        }));
        expect(() => readUsageSummaryQuery({ group_by: 'DATE(created_date)' }, TODAY)).toThrow(expect.objectContaining({
            fieldErrors: [expect.objectContaining({ field: 'group_by', code: 'invalid' })],
        }));
    });

    it('refuses days that are not real, a period backwards and a period longer than 366 days', () => {
        expect(() => readUsageSummaryQuery({ from: '2026-02-30' }, TODAY)).toThrow(expect.objectContaining({
            fieldErrors: [expect.objectContaining({ field: 'from', code: 'format' })],
        }));
        expect(() => readUsageSummaryQuery({ to: '13/12/2026' }, TODAY)).toThrow(expect.objectContaining({
            fieldErrors: [expect.objectContaining({ field: 'to', code: 'format' })],
        }));
        expect(() => readUsageSummaryQuery({ from: '2026-12-10', to: '2026-12-09' }, TODAY)).toThrow(expect.objectContaining({
            fieldErrors: [expect.objectContaining({ field: 'from', code: 'invalid' })],
        }));
        // 2024 is a leap year: 366 days fit, 367 do not
        expect(readUsageSummaryQuery({ from: '2024-01-01', to: '2024-12-31' }, TODAY).to).toBe('2024-12-31');
        expect(() => readUsageSummaryQuery({ from: '2024-01-01', to: '2025-01-01' }, TODAY)).toThrow(expect.objectContaining({
            fieldErrors: [expect.objectContaining({ field: 'to', code: 'out_of_range' })],
        }));
    });

    it('counts calendar days on the clock of the server', () => {
        const day = parseDay('2026-03-08')!;
        expect(dayOf(day)).toBe('2026-03-08');
        expect(dayOf(nextDay(day))).toBe('2026-03-09');
        expect(dayOf(nextDay(parseDay('2026-12-31')!))).toBe('2027-01-01');
    });
});

describe('AI.USAGE.CUSTOMERS_SEE', () => {
    it('is "tiers" by default: the customers never see the models unless the project says so', () => {
        expect(normalizeAIConfig({}).USAGE.CUSTOMERS_SEE).toBe('tiers');
        expect(aiConfigProblems(normalizeAIConfig({}))).toEqual([]);
        expect(aiConfigProblems(normalizeAIConfig({ USAGE: { CUSTOMERS_SEE: 'models' } }))).toEqual([]);
    });

    it('a value that is not one of the list stops the server with a clear message (a typo never shows the models)', () => {
        expect(aiConfigProblems(normalizeAIConfig({ USAGE: { CUSTOMERS_SEE: 'model' } })))
            .toEqual(['AI.USAGE.CUSTOMERS_SEE must be one of tiers, models (it is "model")']);
    });
});
