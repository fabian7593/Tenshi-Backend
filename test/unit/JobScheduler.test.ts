import ConfigManager from '@TenshiJS/config/ConfigManager';
import { eventBus } from '@TenshiJS/events/EventBus';
import {
    isPrimaryInstance, jobsRunning, listJobs, registerJob, rescheduleJobs, resetJobsForTests, runJob, startJobs, stopJobs
} from '@TenshiJS/jobs/JobScheduler';

const config = ConfigManager.getInstance().getConfig();

describe('JobScheduler', () => {
    const originalInstance = process.env.NODE_APP_INSTANCE;
    afterEach(async () => {
        await resetJobsForTests();
        config.JOBS.ENABLED = false;
        if (originalInstance === undefined) delete process.env.NODE_APP_INSTANCE; else process.env.NODE_APP_INSTANCE = originalInstance;
    });

    it('validates the definitions', () => {
        expect(() => registerJob({ name: '', cron: '* * * * *', handler: () => 1 })).toThrow('name');
        expect(() => registerJob({ name: 'bad', cron: 'every minute', handler: () => 1 })).toThrow('invalid cron');
        registerJob({ name: 'once', cron: '* * * * *', handler: () => 1 });
        expect(() => registerJob({ name: 'once', cron: '* * * * *', handler: () => 1 })).toThrow('already registered');
    });

    it('never overlaps two runs of the same job, and an error never escapes', async () => {
        let release: () => void = () => undefined;
        let runs = 0;
        registerJob({ name: 'slow', cron: '0 0 1 1 *', handler: () => { runs++; return new Promise<void>(resolve => { release = resolve; }); } });
        registerJob({ name: 'broken', cron: '0 0 1 1 *', handler: () => { throw new Error('boom'); } });

        const first = runJob('slow');
        await Promise.resolve();
        expect(jobsRunning()).toBe(true);
        expect(await runJob('slow')).toBe('skipped');
        release();
        expect(await first).toBe('done');
        expect(runs).toBe(1);
        expect(jobsRunning()).toBe(false);

        expect(await runJob('broken')).toBe('failed');
        await expect(runJob('nope')).rejects.toThrow('Unknown job');
    });

    it('schedules only in the first process of a cluster unless the job runs everywhere', async () => {
        expect(isPrimaryInstance({})).toBe(true);
        expect(isPrimaryInstance({ NODE_APP_INSTANCE: '0' })).toBe(true);
        expect(isPrimaryInstance({ NODE_APP_INSTANCE: '1' })).toBe(false);

        config.JOBS.ENABLED = true;
        process.env.NODE_APP_INSTANCE = '1';
        registerJob({ name: 'primary-only', cron: '0 0 1 1 *', handler: () => 1 });
        registerJob({ name: 'everywhere', cron: '0 0 1 1 *', handler: () => 1, everyInstance: true });
        registerJob({ name: 'off', cron: '0 0 1 1 *', handler: () => 1, enabled: false, everyInstance: true });
        expect(startJobs()).toBe(1);
        expect(listJobs()).toEqual([
            { name: 'primary-only', cron: '0 0 1 1 *', scheduled: false },
            { name: 'everywhere', cron: '0 0 1 1 *', scheduled: true },
            { name: 'off', cron: '0 0 1 1 *', scheduled: false },
        ]);
        await stopJobs(0);
        expect(listJobs().every(job => !job.scheduled)).toBe(true);
    });

    it('runs nothing with JOBS.ENABLED=false, and a job registered later starts at once when enabled', async () => {
        config.JOBS.ENABLED = false;
        registerJob({ name: 'a', cron: '0 0 1 1 *', handler: () => 1 });
        expect(startJobs()).toBe(0);
        await resetJobsForTests();

        config.JOBS.ENABLED = true;
        let ran = 0;
        expect(startJobs()).toBe(0);
        registerJob({ name: 'late', cron: '0 0 1 1 *', handler: () => { ran++; }, runOnStart: true });
        expect(listJobs()[0].scheduled).toBe(true);
        await new Promise(resolve => setImmediate(resolve));
        expect(ran).toBe(1);
    });

    it('a job whose cron is a function takes a new pace when the configuration is reloaded (no restart)', async () => {
        config.JOBS.ENABLED = true;
        let expression = '0 * * * *';
        registerJob({ name: 'paced', cron: () => expression, handler: () => 1 });
        registerJob({ name: 'fixed', cron: '0 0 1 1 *', handler: () => 1 });
        startJobs();
        expect(rescheduleJobs()).toEqual([]);
        expression = '0 */2 * * *';
        expect(rescheduleJobs()).toEqual(['paced']);
        expect(listJobs().find(job => job.name === 'paced')).toEqual({ name: 'paced', cron: '0 */2 * * *', scheduled: true });
        expect(rescheduleJobs()).toEqual([]);
        // The event of the hot reload does it by itself
        expression = '*/30 * * * *';
        await eventBus.publish('config.changed', { file: 'tenshi-config.json', changed: ['PLANS.MAINTENANCE_INTERVAL_MINUTES'], needRestart: [] });
        expect(listJobs().find(job => job.name === 'paced')?.cron).toBe('*/30 * * * *');
        expression = '0 */2 * * *';
        rescheduleJobs();
        // An expression that is not valid keeps the one in use
        expression = 'nonsense';
        expect(rescheduleJobs()).toEqual([]);
        expect(listJobs().find(job => job.name === 'paced')?.cron).toBe('0 */2 * * *');
    });
});
