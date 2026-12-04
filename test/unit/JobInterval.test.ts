import { allowedIntervalMinutes, cronEveryMinutes } from '@TenshiJS/jobs/JobInterval';
import { normalizePlansConfig } from '@TenshiJS/config/ConfigManager';

describe('JobInterval (the pace of the billing job is a setting)', () => {
    it('only the paces that split an hour or a day evenly are used; the rest rounds down', () => {
        expect([1, 7, 10, 59, 60, 61, 90, 130, 1000, 5000].map(minutes => allowedIntervalMinutes(minutes))).toEqual([1, 5, 10, 30, 60, 60, 60, 120, 720, 1440]);
        expect([0, -5, NaN, 'abc', null, undefined].map(value => allowedIntervalMinutes(value))).toEqual([60, 60, 60, 60, 60, 60]);
        expect(allowedIntervalMinutes(0, 10)).toBe(10);
    });
    it('writes the cron expression', () => {
        expect(cronEveryMinutes(10)).toBe('*/10 * * * *');
        expect(cronEveryMinutes(60)).toBe('0 * * * *');
        expect(cronEveryMinutes(undefined)).toBe('0 * * * *');
        expect(cronEveryMinutes(180)).toBe('0 */3 * * *');
        expect(cronEveryMinutes(1440)).toBe('0 0 * * *');
    });
    it('PLANS.MAINTENANCE_INTERVAL_MINUTES, RETRY_DAYS and TRIAL_NOTICE_DAYS have safe defaults', () => {
        expect(normalizePlansConfig({})).toEqual(expect.objectContaining({ MAINTENANCE_INTERVAL_MINUTES: 60, RETRY_DAYS: [1, 2], TRIAL_NOTICE_DAYS: 3 }));
        expect(normalizePlansConfig({ MAINTENANCE_INTERVAL_MINUTES: 45, RETRY_DAYS: [3, 1, 1, -2, 'x', 0.5], TRIAL_NOTICE_DAYS: 0 }))
            .toEqual(expect.objectContaining({ MAINTENANCE_INTERVAL_MINUTES: 30, RETRY_DAYS: [0.5, 1, 3], TRIAL_NOTICE_DAYS: 0 }));
        expect(normalizePlansConfig({ RETRY_DAYS: [] }).RETRY_DAYS).toEqual([]);
        expect(normalizePlansConfig({ RETRY_DAYS: 'nope' }).RETRY_DAYS).toEqual([1, 2]);
    });
});
