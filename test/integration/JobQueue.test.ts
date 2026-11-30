import { DataSource, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { withTransaction } from '@TenshiJS/persistance/Transaction';
import { Job } from '@TenshiJS/entity/Job';
import { JobQueue } from '@TenshiJS/queue/JobQueue';
import { JobRepository } from '@TenshiJS/queue/JobRepository';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { purgeOldJobs } from '@TenshiJS/queue/JobRetention';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

const config = ConfigManager.getInstance().getConfig();
const ENTITIES = applicationEntities(config);
const run = newRunId();
/** Every job of this suite has a type starting with this (the cleanup removes only them). */
const type = (name: string) => `${run}.${name}`;
const fast = () => ({ ...config.QUEUE, CONCURRENCY: 4, POLL_INTERVAL_MS: 20, BACKOFF_BASE_MS: 20, BACKOFF_MAX_MS: 40, LEASE_SECONDS: 30 });

describeWithDb('the durable queue against MariaDB (FOR UPDATE SKIP LOCKED, leases, retries, two workers)', () => {
    let dataSource: DataSource;
    let other: DataSource;
    let repository: JobRepository;
    let queue: JobQueue;

    beforeAll(async () => {
        dataSource = await Database.getInstance(ENTITIES);
        // A second DataSource: another process of a cluster, with its own pool
        other = new DataSource(Database.buildOptions(config, ENTITIES) as any);
        await other.initialize();
        repository = new JobRepository();
        queue = new JobQueue(() => repository);
    });

    afterAll(async () => {
        await dataSource.getRepository(Job).delete({ type: Like(`${run}.%`) });
        await other.destroy();
        await Database.closeConnection();
    });

    const row = (id: number) => dataSource.getRepository(Job).findOneByOrFail({ id });

    it('writes a job once per idempotency key, and only when the transaction of the caller commits', async () => {
        const first = await queue.enqueue(type('once'), { a: 1 }, { idempotencyKey: `${run}-key` });
        const again = await queue.enqueue(type('once'), { a: 2 }, { idempotencyKey: `${run}-key` });
        expect(first.created).toBe(true);
        expect(again).toEqual(expect.objectContaining({ id: first.id, created: false }));
        expect(JSON.parse((await row(first.id)).payload)).toEqual({ a: 1 });

        await expect(withTransaction(async (manager) => {
            await queue.enqueue(type('rolled-back'), {}, { manager });
            throw new Error('the work failed');
        })).rejects.toThrow('the work failed');
        expect(await dataSource.getRepository(Job).count({ where: { type: type('rolled-back') } })).toBe(0);
        await withTransaction(async (manager) => { await queue.enqueue(type('committed'), {}, { manager }); });
        expect(await dataSource.getRepository(Job).count({ where: { type: type('committed') } })).toBe(1);
    });

    it('a claimed job belongs to one worker until its lease ends; then another worker takes it (a worker that died)', async () => {
        const { id } = await queue.enqueue(type('lease'), {}, { maxAttempts: 2 });
        const otherRepository = new JobRepository().withManager(other.manager);
        const [taken] = await repository.claim('worker-a', [type('lease')], 5, 30);
        expect(taken).toEqual(expect.objectContaining({ id, status: 'running', locked_by: 'worker-a', attempts: 1 }));
        expect(await otherRepository.claim('worker-b', [type('lease')], 5, 30)).toEqual([]);
        expect(await repository.extendLease(id, 'worker-a', new Date(Date.now() + 60000))).toBe(true);
        expect(await repository.extendLease(id, 'worker-b', new Date(Date.now() + 60000))).toBe(false);

        // worker-a stops answering: its lease ends
        await dataSource.query('UPDATE jobs SET locked_until = ? WHERE id = ?', [new Date(Date.now() - 1000), id]);
        const [retaken] = await otherRepository.claim('worker-b', [type('lease')], 5, 30);
        expect(retaken).toEqual(expect.objectContaining({ id, locked_by: 'worker-b', attempts: 2 }));
        // worker-a comes back late: it no longer owns the job
        expect(await repository.complete(id, 'worker-a')).toBe(false);
        expect(await repository.fail(id, 'worker-a', 'late', null)).toBe(false);

        // The lease ends again after the last attempt: the job is dead, not run a third time
        await dataSource.query('UPDATE jobs SET locked_until = ? WHERE id = ?', [new Date(Date.now() - 1000), id]);
        expect(await repository.claim('worker-c', [type('lease')], 5, 30)).toEqual([]);
        expect(await row(id)).toEqual(expect.objectContaining({ status: 'dead', last_error: expect.stringContaining('lease expired') }));
        expect(await repository.claim('worker-c', [], 5, 30)).toEqual([]);
    });

    it('retries with backoff, buries after the last attempt; an admin retries a dead job and cancels a pending one', async () => {
        let calls = 0;
        queue.register(type('flaky'), async () => { calls++; throw new Error(`failure ${calls}`); }, { maxAttempts: 2 });
        const { id } = await queue.enqueue(type('flaky'), {});
        const worker = new JobWorker({ queue, repository, settings: fast });
        const before = Date.now();
        await worker.runOnce();
        expect(await row(id)).toEqual(expect.objectContaining({ status: 'failed', attempts: 1, last_error: 'failure 1' }));
        // The retry is planned from the moment of the failure on (the column keeps whole seconds, so compare
        // against the start of the second the run began in; under load the check itself may come later)
        expect((await row(id)).run_at.getTime()).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
        await new Promise(resolve => setTimeout(resolve, 1100));
        await worker.runOnce();
        expect(await row(id)).toEqual(expect.objectContaining({ status: 'dead', attempts: 2, last_error: 'failure 2' }));

        expect(await repository.cancel(id)).toBe(false);
        expect(await repository.retry(id)).toBe(true);
        expect(await row(id)).toEqual(expect.objectContaining({ status: 'pending', attempts: 0, finished_at: null }));
        expect(await repository.retry(id)).toBe(false);
        expect(await repository.cancel(id)).toBe(true);
        expect((await row(id)).status).toBe('canceled');

        const { rows, total } = await repository.list({ type: type('flaky'), status: 'canceled', queue: 'default', from: new Date(Date.now() - 60000), to: new Date() }, 1, 10);
        expect(total).toBe(1);
        expect(rows[0].id).toBe(id);
        expect(await repository.findJob(999999999)).toBeNull();
    });

    it('two workers of two processes take 40 jobs at the same time: each job runs exactly once', async () => {
        const ran: number[] = [];
        const by: Record<string, number> = {};
        const handler = async (_payload: unknown, context: { jobId: number }) => {
            ran.push(context.jobId);
            await new Promise(resolve => setTimeout(resolve, 15));
        };
        const queueA = new JobQueue(() => repository);
        const repositoryB = new JobRepository().withManager(other.manager);
        const queueB = new JobQueue(() => repositoryB);
        queueA.register(type('parallel'), async (payload, context) => { by.a = (by.a ?? 0) + 1; await handler(payload, context); });
        queueB.register(type('parallel'), async (payload, context) => { by.b = (by.b ?? 0) + 1; await handler(payload, context); });
        const ids: number[] = [];
        for (let i = 0; i < 40; i++) ids.push((await queueA.enqueue(type('parallel'), { i })).id);

        const workerA = new JobWorker({ queue: queueA, repository, workerId: `${run}-a`, settings: fast });
        const workerB = new JobWorker({ queue: queueB, repository: repositoryB, workerId: `${run}-b`, settings: fast });
        // Both polling loops at the same time, like two processes of PM2
        workerA.start();
        workerB.start();
        const deadline = Date.now() + 20000;
        while (ran.length < 40 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
        await Promise.all([workerA.stop(5000), workerB.stop(5000)]);
        // Nothing more arrives after both stopped
        await new Promise(resolve => setTimeout(resolve, 100));

        expect(ran.length).toBe(40);
        expect(new Set(ran).size).toBe(40);
        expect([...ran].sort((x, y) => x - y)).toEqual([...ids].sort((x, y) => x - y));
        expect((by.a ?? 0) + (by.b ?? 0)).toBe(40);
        expect(by.a).toBeGreaterThan(0);
        expect(by.b).toBeGreaterThan(0);
        const statuses = await dataSource.query('SELECT status, COUNT(*) AS n FROM jobs WHERE type = ? GROUP BY status', [type('parallel')]);
        expect(statuses.map((s: any) => [s.status, Number(s.n)])).toEqual([['succeeded', 40]]);
    });

    it('the worker loop of a process runs jobs in the background; the retention deletes old finished jobs', async () => {
        const done: number[] = [];
        queue.register(type('loop'), async (_payload, context) => { done.push(context.jobId); });
        const worker = new JobWorker({ queue, repository, settings: fast });
        worker.start();
        const { id } = await queue.enqueue(type('loop'), {});
        const deadline = Date.now() + 5000;
        while (!done.includes(id) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
        expect(await worker.stop(2000)).toBe(true);
        expect((await row(id)).status).toBe('succeeded');

        // Finished 10 days ago: older than QUEUE.RETENTION_DAYS (7)
        await dataSource.query('UPDATE jobs SET finished_at = ? WHERE id = ?', [new Date(Date.now() - 10 * 86_400_000), id]);
        const deadId = (await queue.enqueue(type('old-dead'), {})).id;
        await dataSource.query("UPDATE jobs SET status = 'dead', finished_at = ? WHERE id = ?", [new Date(Date.now() - 40 * 86_400_000), deadId]);
        expect(await purgeOldJobs(new Date(), repository)).toBeGreaterThanOrEqual(2);
        expect(await repository.findJob(id)).toBeNull();
        expect(await repository.findJob(deadId)).toBeNull();
        const keep = { ...config.QUEUE };
        config.QUEUE.RETENTION_DAYS = 0;
        config.QUEUE.DEAD_RETENTION_DAYS = 0;
        expect(await purgeOldJobs(new Date(), repository)).toBe(0);
        Object.assign(config.QUEUE, keep);
    });
});
