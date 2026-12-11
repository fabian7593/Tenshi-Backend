/**
 * The durable queue without a database: the backoff, the handler registry, the worker loop (with an
 * in-memory repository), durable subscribers of the event bus and the queued emails.
 */
import { backoffDelayMs } from '@TenshiJS/queue/Backoff';
import { JobQueue } from '@TenshiJS/queue/JobQueue';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { PermanentJobError } from '@TenshiJS/queue/JobErrors';
import { errorText, isDuplicateKeyError } from '@TenshiJS/queue/JobRepository';
import { Job } from '@TenshiJS/entity/Job';
import { EventBus } from '@TenshiJS/events/EventBus';
import ConfigManager, { QueueConfig } from '@TenshiJS/config/ConfigManager';
import EmailService, { emailFromJobPayload, emailToJobPayload, EMAIL_JOB_TYPE } from '@TenshiJS/services/EmailServices/EmailService';

const config = ConfigManager.getInstance().getConfig();

/** The table jobs in memory, with the same ownership rules as JobRepository. */
class MemoryJobs {
    rows = new Map<number, Job>();
    private next = 1;
    claims = 0;

    async insert(job: any) {
        if (job.idempotencyKey) {
            const existing = [...this.rows.values()].find(row => row.idempotency_key === job.idempotencyKey);
            if (existing) return { job: existing, created: false };
        }
        const row = Object.assign(new Job(), {
            id: this.next++, queue: job.queue, type: job.type, payload: JSON.stringify(job.payload), status: 'pending', attempts: 0,
            max_attempts: job.maxAttempts, run_at: job.runAt, locked_by: null, locked_until: null, last_error: null,
            idempotency_key: job.idempotencyKey, finished_at: null,
        });
        this.rows.set(row.id, row);
        return { job: row, created: true };
    }
    withManager() { return this; }
    async claim(workerId: string, types: string[], limit: number, leaseSeconds: number) {
        this.claims++;
        const now = Date.now();
        const ready = [...this.rows.values()].filter(row => types.includes(row.type) &&
            ((['pending', 'failed'].includes(row.status) && row.run_at.getTime() <= now) || (row.status === 'running' && (row.locked_until?.getTime() ?? 0) < now)))
            .slice(0, limit);
        for (const row of ready) Object.assign(row, { status: 'running', locked_by: workerId, locked_until: new Date(now + leaseSeconds * 1000), attempts: row.attempts + 1 });
        return ready.map(row => Object.assign(new Job(), row));
    }
    async extendLease() { return true; }
    async complete(id: number, workerId: string) {
        const row = this.rows.get(id)!;
        if (row.locked_by !== workerId) return false;
        Object.assign(row, { status: 'succeeded', locked_by: null, finished_at: new Date() });
        return true;
    }
    async fail(id: number, workerId: string, error: string, retryAt: Date | null) {
        const row = this.rows.get(id)!;
        if (row.locked_by !== workerId) return false;
        Object.assign(row, retryAt ? { status: 'failed', run_at: retryAt, locked_by: null, last_error: error }
                                   : { status: 'dead', locked_by: null, last_error: error, finished_at: new Date() });
        return true;
    }
}

const settings = (overrides: Partial<QueueConfig> = {}) => () => ({ ...config.QUEUE, CONCURRENCY: 2, POLL_INTERVAL_MS: 10,
    BACKOFF_BASE_MS: 1, BACKOFF_MAX_MS: 2, LEASE_SECONDS: 30, ...overrides });

function setup(overrides: Partial<QueueConfig> = {}) {
    const memory = new MemoryJobs();
    const queue = new JobQueue(() => memory as any);
    const worker = new JobWorker({ queue, repository: memory as any, workerId: 'test-worker', settings: settings(overrides) });
    return { memory, queue, worker };
}

describe('backoff: exponential with jitter, capped', () => {
    it('doubles on every attempt, half fixed and half random, never above the maximum', () => {
        expect(backoffDelayMs(1, 1000, 60000, () => 0)).toBe(500);
        expect(backoffDelayMs(1, 1000, 60000, () => 0.999999)).toBe(1000);
        expect(backoffDelayMs(3, 1000, 60000, () => 0)).toBe(2000);
        expect(backoffDelayMs(10, 1000, 60000, () => 1)).toBe(60000);
        expect(backoffDelayMs(0, 1000, 60000, () => 0)).toBe(500);
        expect(backoffDelayMs(500, 1000, 60000, () => 0)).toBe(30000);
    });
});

describe('JobQueue: handlers and enqueue', () => {
    it('registers handlers by type, refuses bad names and handlers, and lists the types', () => {
        const { queue } = setup();
        expect(() => queue.register('', async () => undefined)).toThrow(/1 to 100/);
        expect(() => queue.register('x'.repeat(101), async () => undefined)).toThrow(/1 to 100/);
        expect(() => queue.register('a.b', 'nope' as any)).toThrow(/must be a function/);
        queue.register('a.b', async () => undefined, { maxAttempts: 2, queue: 'mine' });
        queue.register('a.b', async () => undefined, { maxAttempts: 3 });
        expect(queue.registeredTypes()).toEqual(['a.b']);
        queue.unregister('a.b');
        expect(queue.handlerOf('a.b')).toBeNull();
        queue.register('c', async () => undefined);
        queue.clear();
        expect(queue.registeredTypes()).toEqual([]);
    });

    it('uses the defaults of the type, the delay and the idempotency key', async () => {
        const { queue, memory } = setup();
        queue.register('mail', async () => undefined, { maxAttempts: 7, queue: 'email' });
        const first = await queue.enqueue('mail', { to: 'a' }, { idempotencyKey: 'k1', delayMs: 60000 });
        expect(first.created).toBe(true);
        expect(first.job.queue).toBe('email');
        expect(first.job.max_attempts).toBe(7);
        expect(first.job.run_at.getTime()).toBeGreaterThan(Date.now() + 50000);
        const again = await queue.enqueue('mail', { to: 'b' }, { idempotencyKey: 'k1' });
        expect(again).toEqual(expect.objectContaining({ id: first.id, created: false }));
        // Without defaults: QUEUE.MAX_ATTEMPTS and the queue "default"; with a manager the repository joins it
        const other = await queue.enqueue('other', null, { manager: {} as any, runAt: new Date(0) });
        expect(other.job).toEqual(expect.objectContaining({ queue: 'default', max_attempts: config.QUEUE.MAX_ATTEMPTS }));
        expect(memory.rows.size).toBe(2);
    });
});

describe('JobWorker: runs, retries, buries and stops', () => {
    it('runs a job and marks it succeeded; a failure is retried with backoff until it works', async () => {
        const { queue, worker, memory } = setup();
        let calls = 0;
        queue.register('flaky', async (payload: any, context) => {
            calls++;
            expect(payload).toEqual({ n: 1 });
            expect(context).toEqual(expect.objectContaining({ type: 'flaky', queue: 'default', maxAttempts: 3 }));
            if (calls < 3) throw new Error(`attempt ${calls} failed with Bearer abcdefghijklmnopqrstuvwxyz123456`);
        }, { maxAttempts: 3 });
        const { id } = await queue.enqueue('flaky', { n: 1 });
        await worker.runOnce();
        expect(memory.rows.get(id)).toEqual(expect.objectContaining({ status: 'failed', attempts: 1 }));
        // The error is stored masked
        expect(memory.rows.get(id)!.last_error).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
        // Each retry waits its backoff (1-2 ms here) before it is ready again
        const deadline = Date.now() + 2000;
        while (memory.rows.get(id)!.status !== 'succeeded' && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 10));
            await worker.runUntilIdle(2000);
        }
        expect(memory.rows.get(id)).toEqual(expect.objectContaining({ status: 'succeeded', attempts: 3 }));
        expect(calls).toBe(3);
    });

    it('the last failed attempt, a PermanentJobError and a type without handler make the job dead', async () => {
        // The retry is far away: on a slow machine one of a few milliseconds would run inside runUntilIdle, until the job is dead
        const { queue, worker, memory } = setup({ BACKOFF_BASE_MS: 60_000, BACKOFF_MAX_MS: 60_000 });
        queue.register('always', async () => { throw new Error('down'); }, { maxAttempts: 1 });
        queue.register('permanent', async () => { throw new PermanentJobError('the row is gone'); }, { maxAttempts: 5 });
        queue.register('bad-json', async () => undefined);
        const always = await queue.enqueue('always', {});
        const permanent = await queue.enqueue('permanent', {});
        const broken = await queue.enqueue('bad-json', {});
        memory.rows.get(broken.id)!.payload = '{not json';
        await worker.runUntilIdle(2000);
        expect(memory.rows.get(always.id)).toEqual(expect.objectContaining({ status: 'dead', last_error: 'down' }));
        expect(memory.rows.get(permanent.id)).toEqual(expect.objectContaining({ status: 'dead', attempts: 1 }));
        expect(memory.rows.get(broken.id)!.status).toBe('failed');

        // A job whose type is unregistered after it was taken
        const late = await queue.enqueue('always', {});
        const claimed = await memory.claim('test-worker', ['always'], 1, 30);
        queue.unregister('always');
        await (worker as any).execute(claimed[0]);
        expect(memory.rows.get(late.id)!.last_error).toMatch(/No handler is registered/);
    });

    it('polls in the background with the concurrency of QUEUE, idles while MODULES.queue is false, and stop() waits for the jobs in course', async () => {
        const modules = ConfigManager.getInstance().getConfig().MODULES;
        modules.queue = false;
        const memory = new MemoryJobs();
        const queue = new JobQueue(() => memory as any);
        const worker = new JobWorker({ queue, repository: memory as any, settings: () => settings()() });
        expect(worker.workerId).toMatch(/:\d+:[0-9a-f]{6}$/);
        let running = 0;
        let maxRunning = 0;
        queue.register('slow', async () => {
            running++;
            maxRunning = Math.max(maxRunning, running);
            await new Promise(resolve => setTimeout(resolve, 30));
            running--;
        });
        for (let i = 0; i < 5; i++) await queue.enqueue('slow', { i });
        worker.start();
        worker.start();
        expect(worker.isRunning()).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 60));
        expect([...memory.rows.values()].every(row => row.status === 'pending')).toBe(true);
        modules.queue = true;
        const deadline = Date.now() + 3000;
        while ([...memory.rows.values()].some(row => row.status !== 'succeeded') && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect([...memory.rows.values()].every(row => row.status === 'succeeded')).toBe(true);
        expect(maxRunning).toBe(2);

        await queue.enqueue('slow', { last: true });
        await new Promise(resolve => setTimeout(resolve, 25));
        expect(worker.inFlightCount()).toBeGreaterThanOrEqual(0);
        expect(await worker.stop(2000)).toBe(true);
        expect(worker.isRunning()).toBe(false);
    });

    it('stop() answers false when a job is still running at the timeout; a database error never stops the loop', async () => {
        const { queue, worker, memory } = setup();
        queue.register('stuck', () => new Promise(resolve => setTimeout(resolve, 400)));
        await queue.enqueue('stuck', {});
        const original = memory.claim.bind(memory);
        let failures = 0;
        memory.claim = async (...args: any[]) => {
            if (failures++ === 0) throw new Error('the database is down');
            return (original as any)(...args);
        };
        worker.start();
        const deadline = Date.now() + 2000;
        while (worker.inFlightCount() === 0 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
        expect(failures).toBeGreaterThan(1);
        expect(await worker.stop(20)).toBe(false);
        await new Promise(resolve => setTimeout(resolve, 450));
    });
});

describe('the helpers of the repository', () => {
    it('recognizes a duplicate key and keeps errors short and masked', () => {
        expect(isDuplicateKeyError({ code: 'ER_DUP_ENTRY' })).toBe(true);
        expect(isDuplicateKeyError({ errno: 1062 })).toBe(true);
        expect(isDuplicateKeyError({ driverError: { code: 'ER_DUP_ENTRY' } })).toBe(true);
        expect(isDuplicateKeyError({ driverError: { errno: 1062 } })).toBe(true);
        expect(isDuplicateKeyError(new Error('other'))).toBe(false);
        expect(errorText('x'.repeat(5000))).toHaveLength(2000);
        expect(errorText(new Error('boom'))).toBe('boom');
    });
});

describe('durable subscribers of the event bus', () => {
    it('writes the event as a job of type event:<name> and runs the handler from the job', async () => {
        const jobs: Array<{ type: string; payload: any }> = [];
        const handlers = new Map<string, (payload: any) => unknown>();
        const queue = {
            register: (type: string, handler: (payload: any) => unknown) => { handlers.set(type, handler); },
            enqueue: async (type: string, payload: any) => { jobs.push({ type, payload }); },
        };
        const bus = new EventBus<any>();
        const seen: any[] = [];
        expect(() => bus.onDurable('user.registered', 'x' as any, { name: 'crm' })).toThrow(/must be a function/);
        expect(() => bus.onDurable('user.registered', async () => undefined, { name: ' ' } as any)).toThrow(/needs a name/);
        const off = bus.onDurable('user.registered', async (event: any) => { seen.push(event); }, { name: 'crm:add', queue, maxAttempts: 3 });
        await bus.publish('user.registered', { userId: 'u1' });
        expect(jobs).toEqual([{ type: 'event:crm:add', payload: { event: 'user.registered', payload: { userId: 'u1' } } }]);
        await handlers.get('event:crm:add')!(jobs[0].payload);
        expect(seen).toEqual([{ userId: 'u1' }]);
        off();
        await bus.publish('user.registered', { userId: 'u2' });
        expect(jobs).toHaveLength(1);
    });
});

describe('emails through the queue (EMAIL.USE_QUEUE)', () => {
    afterEach(() => {
        config.EMAIL.USE_QUEUE = false;
        jest.restoreAllMocks();
    });

    it('keeps the attachments through JSON', () => {
        const payload = emailToJobPayload({ toMail: 'a@example.com', subject: 's', message: '<b>x</b>',
            attachments: [{ filename: 'a.txt', content: Buffer.from('hello') }, { filename: 'b.pdf', path: '/tmp/b.pdf' }] });
        const back = emailFromJobPayload(JSON.parse(JSON.stringify(payload)));
        expect(back.attachments?.[0].content?.toString()).toBe('hello');
        expect(back.attachments?.[1]).toEqual({ filename: 'b.pdf', path: '/tmp/b.pdf', content: undefined });
        expect(emailFromJobPayload({ toMail: 'x' }).attachments).toEqual([]);
        expect(emailToJobPayload({ toMail: 'x', subject: '', message: '' }).attachments).toEqual([]);
    });

    it('sendEmail enqueues instead of sending; the job sends it and throws when the transporter fails', async () => {
        const queueModule = require('@TenshiJS/queue/JobQueue');
        const enqueue = jest.spyOn(queueModule.jobQueue, 'enqueue').mockResolvedValue({ id: 1, created: true } as any);
        config.EMAIL.USE_QUEUE = true;
        const service = EmailService.getInstance();
        expect(await service.sendEmail({ toMail: 'a@example.com', subject: 's', message: 'm' })).toBe(true);
        expect(enqueue).toHaveBeenCalledWith(EMAIL_JOB_TYPE, expect.objectContaining({ toMail: 'a@example.com' }), { queue: 'email' });
        enqueue.mockRejectedValueOnce(new Error('the database is down'));
        expect(await service.sendEmail({ toMail: 'a@example.com', subject: 's', message: 'm' })).toBe(false);

        let handler: (payload: any) => Promise<unknown> = async () => undefined;
        EmailService.registerQueueHandler({ register: (_type, registered) => { handler = registered as any; } });
        const sendNow = jest.spyOn(service, 'sendNow').mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        await expect(handler({ toMail: 'a@example.com', subject: 's', message: 'm' })).resolves.toBeUndefined();
        await expect(handler({ toMail: 'a@example.com', subject: 's', message: 'm' })).rejects.toThrow(/will be retried/);
        expect(sendNow).toHaveBeenCalledTimes(2);
    });
});
