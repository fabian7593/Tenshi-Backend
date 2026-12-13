import { DataSource, In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { AIChatRequest, AIChatResult } from '@TenshiJS/ai/AITypes';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { AiConversation, AiMessage, AiRun, AiRunStep, AiUsage } from '@TenshiJS/ai/entities';
import { AITool } from '@TenshiJS/ai/tools/ToolLoop';
import { AgentDefinition } from '@TenshiJS/ai/agents/Agent';
import { registerAgentRun, unregisterAgentRun } from '@TenshiJS/ai/agents/AgentRuns';
import { AgentRunError, AgentRunService } from '@TenshiJS/ai/agents/AgentRunService';
import { AGENT_RUN_JOB, AgentRunExecutor, handleAgentRunJob } from '@TenshiJS/ai/agents/AgentRunExecutor';
import { RunBudgetPauseError, trackRunBudget, untrackRunBudget } from '@TenshiJS/ai/agents/RunBudget';
import { superviseAgentRuns } from '@TenshiJS/ai/agents/RunWatchdog';
import { RunRepository } from '@TenshiJS/ai/agents/RunRepository';
import { systemContext } from '@TenshiJS/events/EventContext';
import { jobQueue } from '@TenshiJS/queue/JobQueue';
import { JobRepository } from '@TenshiJS/queue/JobRepository';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { CreditService, setReservationCheck } from '@TenshiJS/credits/CreditService';
import { CreditOwner, userOwner } from '@TenshiJS/credits/CreditOwner';
import { DatabaseCreditMeter } from '@TenshiJS/credits/DatabaseCreditMeter';
import { PAUSE_AT_PERCENT_METRIC, runBudgetCheck } from '@TenshiJS/credits/CreditBudget';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    F1 against MariaDB: every run of agents is a job of the durable queue with a checkpoint per step.
    A run ends completed, paused or failed, always: the worker that dies in the middle loses its lease
    and another one goes on without doing a step twice; the pause at N % of the credits comes before
    the call that would pass it (by the configuration and by the plan); a failure releases the
    credits the run held; the job of the stuck runs closes what nobody works on; cancel, continue and
    close. Everything with the fake provider. It only removes the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the connection: the credits (and their tables) are loaded in this process
config.MODULES.credits = true;
const run = newRunId();
const MODEL = `fake-${run}`;
const startedAt = new Date(Date.now() - 5000);
const userOf = (name: string) => `${run}-${name}`;
const viewerOf = (name: string) => ({ userId: userOf(name), isAdmin: false });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A fake provider whose call number N can be held until the test lets it go (a worker in the middle of a call). */
class GatedProvider extends FakeProvider {
    private gate: Promise<void> | null = null;
    private open: (() => void) | null = null;
    private holdAt: number | null = null;
    /** Calls that reached the provider (also the held ones) */
    arrived = 0;

    hold(callNumber: number): void {
        this.holdAt = callNumber;
        this.gate = new Promise(resolve => { this.open = resolve; });
    }

    release(): void {
        this.open?.();
    }

    /** Forgets the scripted replies that were not used. */
    forget(): void {
        (this as any).queue.splice(0);
    }

    async chat(request: AIChatRequest): Promise<AIChatResult> {
        this.arrived++;
        if (this.arrived === this.holdAt && this.gate) {
            const gate = this.gate;
            this.holdAt = null;
            await gate;
        }
        return super.chat(request);
    }
}

/** Each answer uses 100 + 100 tokens: 200 credits at the rate of this suite. */
const used = (text: string) => ({ text, usage: { inputTokens: 100, outputTokens: 100 } });
const agent = (name: string): AgentDefinition => ({ name, role: name.toUpperCase(), maxTokens: 100 });

describeWithDb('Runs of agents in MariaDB (queue, checkpoints, leases, budget, watchdog)', () => {
    let ds: DataSource;
    let credits: CreditService;
    let runs: RunRepository;
    let service: AgentRunService;
    const fake = new GatedProvider({ model: MODEL });
    const planIds: number[] = [];
    const names: string[] = [];
    const worker = new JobWorker({ workerId: `${run}-worker`, settings: () => ({ ...config.QUEUE, CONCURRENCY: 1, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20, LEASE_SECONDS: 5 }) });

    /** Registers an agent run of this suite (its name is unique to the run of the tests). */
    function define(short: string, flow: (orchestrator: any, input: any) => Promise<string>, partial?: (steps: any[]) => string): string {
        const name = `${run}-${short}`;
        names.push(name);
        registerAgentRun({ name, readInput: (body: any) => {
            if (body?.bad) throw new Error('"bad" is not allowed');
            return body;
        }, describeInput: (input: any) => String(input?.text ?? 'go'), run: flow, partial });
        return name;
    }

    /** The worker takes jobs until the run is no longer queued or running. */
    async function drain(id: string, timeoutMs: number = 15_000): Promise<AiRun> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            await worker.runOnce();
            const row = await ds.getRepository(AiRun).findOneByOrFail({ id });
            if (row.status !== 'queued' && row.status !== 'running') return row;
            await sleep(25);
        }
        throw new Error(`the run ${id} did not stop in time`);
    }

    async function give(who: CreditOwner, amount: number) {
        await credits.grant(who, { type: 'grant', credits: amount, reason: 'test period', reference: null, key: `${run}-${who.id}-${Date.now()}-${Math.random()}`,
                                   expiresAt: null, paymentId: null, createdBy: null });
    }

    const start = (who: string, name: string, input: unknown = { text: 'go' }, conversation: string | null = null) =>
        service.start(viewerOf(who), name, input, conversation, systemContext());
    const stepsOf = async (id: string) => (await runs.stepsOf(id)).map(step => `${step.index}:${step.agent}:${step.status}`);
    const messagesOf = async (conversationId: string) =>
        (await ds.getRepository(AiMessage).find({ where: { conversation_id: conversationId }, order: { id: 'ASC' } })).map(m => `${m.role}:${m.kind}`);

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
        credits = new CreditService();
        runs = new RunRepository();
        service = new AgentRunService(runs);
        // 1 credit per token for the model of this suite
        await ds.query('INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, ?, ?, ?)', ['fake', MODEL, 1_000_000, 1_000_000]);
        resetAI();
        AIProviderFactory.useProvider(fake);
        useCreditMeter(new DatabaseCreditMeter(credits));
        setReservationCheck(runBudgetCheck(credits.repository));
        jobQueue.register(AGENT_RUN_JOB, handleAgentRunJob);
        // With the module credits every call of a user needs credits: the users of most tests have plenty
        for (const who of ['alice', 'bob']) await give(userOwner(userOf(who)), 1_000_000);
    });

    beforeEach(() => {
        fake.setHandler(null);
        fake.forget();
        config.AI.CREDITS.PAUSE_AT_PERCENT = 90;
    });

    afterAll(async () => {
        jobQueue.unregister(AGENT_RUN_JOB);
        useCreditMeter(null);
        setReservationCheck(null);
        names.forEach(unregisterAgentRun);
        const ids = (await ds.getRepository(AiRun).find({ where: { user_id: Like(`${run}-%`) } })).map(r => r.id);
        if (ids.length > 0) {
            await ds.getRepository(AiRunStep).delete({ run_id: In(ids) });
            await ds.getRepository(AiRun).delete({ id: In(ids) });
            for (const id of ids) await ds.query('DELETE FROM jobs WHERE type = ? AND created_date >= ? AND payload LIKE ?', [AGENT_RUN_JOB, startedAt, `%${id}%`]);
        }
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: Like(`${run}-%`) } });
        if (conversations.length > 0) {
            await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
            await ds.getRepository(AiConversation).delete({ id: In(conversations.map(c => c.id)) });
        }
        await ds.getRepository(AiUsage).delete({ user_id: Like(`${run}-%`) });
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: Like(`${run}-%`) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.query('DELETE FROM ai_credit_rates WHERE model = ?', [MODEL]);
        await ds.query('DELETE FROM subscriptions WHERE user_id LIKE ?', [`${run}-%`]);
        if (planIds.length > 0) {
            await ds.query('DELETE FROM plan_limits WHERE plan_id IN (?)', [planIds]);
            await ds.query('DELETE FROM plans WHERE id IN (?)', [planIds]);
        }
        await getPlanCatalog().invalidate();
        resetAI();
        await Database.closeConnection();
    });

    it('a run is a job: it completes with its output, its steps and its conversation', async () => {
        const name = define('pipeline', async (o) => (await o.pipeline([{ agent: agent('a') }, { agent: agent('b') }], 'start')).pop().text);
        fake.reply('first', 'second');
        const started = await start('alice', name, { text: 'Summarize this' });
        expect(started.run).toEqual(expect.objectContaining({ status: 'queued', name, user_id: userOf('alice'), resumes: 0 }));
        expect(started.run.job_id).toEqual(expect.any(Number));
        const job = await new JobRepository().findJob(started.run.job_id!);
        expect(job).toEqual(expect.objectContaining({ type: AGENT_RUN_JOB, status: 'pending', idempotency_key: `${AGENT_RUN_JOB}:${started.run.id}:0` }));

        const done = await drain(started.run.id);
        expect(done).toEqual(expect.objectContaining({ status: 'completed', output: 'second', is_partial: false, lease_token: null, steps: 2 }));
        expect(done.finished_date).toBeInstanceOf(Date);
        expect(await stepsOf(done.id)).toEqual(['0:a:ok', '1:b:ok']);
        expect(await messagesOf(done.conversation_id!)).toEqual(['user:message', 'assistant:message']);
        expect((await new JobRepository().findJob(done.job_id!))!.status).toBe('succeeded');
        // Its calls carry the run in ai_usage, with the credits of each step
        expect((await ds.getRepository(AiUsage).find({ where: { run_id: done.id } })).map(u => u.purpose)).toEqual(['agent:a', 'agent:b']);

        // A second run in the same conversation
        fake.reply('third', 'fourth');
        const second = await start('alice', name, { text: 'again' }, done.conversation_id);
        await drain(second.run.id);
        expect(await messagesOf(done.conversation_id!)).toEqual(['user:message', 'assistant:message', 'user:message', 'assistant:message']);
    });

    it('start refuses an unknown agent, a bad input, a conversation of another user, and works only with the queue', async () => {
        const name = define('noop', async () => 'ok');
        await expect(start('alice', `${run}-missing`)).rejects.toMatchObject({ code: 'unknown_agent' });
        await expect(start('alice', name, { bad: true })).rejects.toMatchObject({ code: 'invalid', message: '"bad" is not allowed' });
        const mine = await start('alice', name);
        await expect(start('bob', name, {}, mine.run.conversation_id)).rejects.toMatchObject({ code: 'not_found' });
        config.MODULES.queue = false;
        try {
            await expect(start('alice', name)).rejects.toMatchObject({ code: 'queue_off' });
        } finally {
            config.MODULES.queue = true;
        }
        await drain(mine.run.id);
        // Only its owner reads it (the super admin too); the list of a user has only its runs
        await expect(service.find(viewerOf('bob'), mine.run.id)).rejects.toMatchObject({ code: 'not_found' });
        expect((await service.find({ userId: 'root', isAdmin: true }, mine.run.id)).run.id).toBe(mine.run.id);
        expect((await service.list(viewerOf('bob'), 1, 10, null)).total).toBe(0);
        expect((await service.list(viewerOf('alice'), 1, 50, 'completed')).rows.map(r => r.id)).toContain(mine.run.id);
        await expect(service.list(viewerOf('alice'), 1, 10, 'sleeping')).rejects.toMatchObject({ code: 'invalid' });
    });

    it('a worker that dies in the middle: the lease ends, another worker goes on and no step is done twice', async () => {
        const name = define('crash', async (o) => (await o.pipeline([{ agent: agent('one') }, { agent: agent('two') }, { agent: agent('three') }], 'x')).pop().text);
        fake.setHandler(request => `answer of ${request.system}`);
        const started = await start('alice', name);
        const jobs = new JobRepository();
        // Worker A takes the job and stops answering in the middle of the second call
        const [job] = await jobs.claim(`${run}-worker-a`, [AGENT_RUN_JOB], 1, 60);
        expect(job.id).toBe(started.run.job_id);
        const callsBefore = fake.arrived;
        fake.hold(callsBefore + 2);
        const a = new AgentRunExecutor().handle({ runId: started.run.id }, { jobId: job.id, type: job.type, queue: job.queue, attempt: 1, maxAttempts: 5, isLastAttempt: false });
        while (fake.arrived < callsBefore + 2) await sleep(20);
        expect(await stepsOf(started.run.id)).toEqual(['0:one:ok']);

        // Its lease ends: worker B takes the job again and goes on from the checkpoint
        await ds.query('UPDATE jobs SET locked_until = ? WHERE id = ?', [new Date(Date.now() - 1000), job.id]);
        const done = await drain(started.run.id);
        expect(done.status).toBe('completed');
        expect(done.output).toBe('answer of THREE');
        // The step "one" was not called again: one + two (held) by A, two + three by B
        expect(fake.arrived - callsBefore).toBe(4);

        // A wakes up: it cannot write anything (its lease token is not the one of the run)
        fake.release();
        await expect(a).resolves.toBeUndefined();
        expect(fake.requests.slice(-4).map(r => r.system).sort()).toEqual(['ONE', 'THREE', 'TWO', 'TWO']);
        expect(await stepsOf(started.run.id)).toEqual(['0:one:ok', '1:two:ok', '2:three:ok']);
        expect((await ds.getRepository(AiRun).findOneByOrFail({ id: started.run.id })).status).toBe('completed');
    });

    it('a provider that is down is tried again by the queue from the last checkpoint; an error that cannot be fixed fails the run', async () => {
        const name = define('retry', async (o) => (await o.pipeline([{ agent: agent('first') }, { agent: agent('second') }], 'x')).pop().text);
        fake.reply('done first', { error: new AIError('unavailable', 'the provider is down') }, 'done second');
        const retried = await drain((await start('alice', name)).run.id);
        expect(retried).toEqual(expect.objectContaining({ status: 'completed', output: 'done second' }));
        expect((await new JobRepository().findJob(retried.job_id!))!.attempts).toBe(2);
        expect(fake.requests.slice(-3).map(r => r.system)).toEqual(['FIRST', 'SECOND', 'SECOND']);

        fake.reply({ error: new AIError('bad_request', 'The model refused the request') });
        const failed = await drain((await start('alice', name)).run.id);
        expect(failed).toEqual(expect.objectContaining({ status: 'failed', error_message: 'The model refused the request', lease_token: null }));
        expect(await messagesOf(failed.conversation_id!)).toEqual(['user:message', 'assistant:run_error']);

        // The last attempt of the job fails the run too
        fake.reply({ error: new AIError('unavailable', 'still down') });
        const last = await start('alice', name);
        await ds.query('UPDATE jobs SET max_attempts = 1 WHERE id = ?', [last.run.job_id]);
        expect((await drain(last.run.id))).toEqual(expect.objectContaining({ status: 'failed', error_message: 'still down' }));
    });

    it('a failed run releases the credits it still held', async () => {
        const who = userOwner(userOf('holder'));
        await give(who, 1000);
        const name = define('fails', async (o) => (await o.runAgent(agent('only'), 'x')).text);
        fake.reply({ error: new AIError('bad_request', 'refused') });
        const started = await start('holder', name);
        // A call of this run that never ended (its worker died during it): it still holds 300
        await credits.reserve(who, 300, 'agent:only', started.run.id);
        expect((await credits.balanceOf(who))).toEqual(expect.objectContaining({ reserved: 300, available: 700 }));
        const failed = await drain(started.run.id);
        expect(failed.status).toBe('failed');
        expect((await credits.balanceOf(who))).toEqual(expect.objectContaining({ balance: 1000, reserved: 0, available: 1000 }));
        // The hold of the call that failed (freed by AIClient) and the one that was left (freed by the end of the run)
        const holds = await ds.getRepository(CreditReservation).find({ where: { run_id: started.run.id } });
        expect(holds.map(hold => hold.status)).toEqual(['released', 'released']);
    });

    it.each([1, 50, 90, 100])('the check of the reservations pauses exactly at %i %% (one credit past it), counting what the period consumed', async (percent) => {
        const who = userOwner(userOf(`exact-${percent}`));
        await give(who, 1000);
        config.AI.CREDITS.PAUSE_AT_PERCENT = percent;
        const runId = `${run}-exact-${percent}`.slice(0, 36);
        trackRunBudget(runId, { override: false });
        try {
            const exact = await credits.reserve(who, percent * 10, 'agent:x', runId);
            await credits.release(exact.id, 'released');
            const past = await credits.reserve(who, percent * 10 + 1, 'agent:x', runId).catch(e => e);
            expect(past).toBeInstanceOf(RunBudgetPauseError);
            expect(past.percent).toBe(percent);
            // Nothing was reserved by the call that paused
            expect((await credits.balanceOf(who)).reserved).toBe(0);
            if (percent === 50) {
                // 400 consumed in the period: 100 more lands on 50 %, 101 passes it
                const spent = await credits.reserve(who, 400, 'agent:x', runId);
                await credits.settle(spent.id, 400, 'agent:x', null);
                expect(await credits.repository.spentInPeriod((await credits.repository.findWallet(who))!.id)).toBe(400);
                await credits.release((await credits.reserve(who, 100, 'agent:x', runId)).id, 'released');
                await expect(credits.reserve(who, 101, 'agent:x', runId)).rejects.toBeInstanceOf(RunBudgetPauseError);
                // A call of no run (or of a run that works elsewhere) is not checked
                await credits.release((await credits.reserve(who, 101, 'chat', null)).id, 'released');
            }
        } finally {
            untrackRunBudget(runId);
        }
    });

    it('a run pauses before the call that would pass the percent; continue goes on past it; with no credits continue answers 402 with them', async () => {
        const who = userOwner(userOf('budget'));
        await give(who, 1000);
        config.AI.CREDITS.PAUSE_AT_PERCENT = 50;
        const name = define('budget', async (o) =>
            (await o.pipeline([{ agent: agent('one') }, { agent: agent('two') }, { agent: agent('three') }, { agent: agent('four') }], 'x')).pop().text);
        fake.reply(used('1'), used('2'), used('3'), used('4'));
        const started = await start('budget', name);
        const requestsBefore = fake.requests.length;
        const paused = await drain(started.run.id);
        // 200 + 200 consumed; the third call (its estimate) would pass 50 % of 1000: it was never made
        expect(paused).toEqual(expect.objectContaining({ status: 'paused', pause_reason: 'budget', lease_token: null, credits: 400 }));
        expect(JSON.parse(paused.pause_detail!)).toEqual(expect.objectContaining({ percent: 50, available: 600 }));
        expect(fake.requests.length - requestsBefore).toBe(2);
        expect(await stepsOf(paused.id)).toEqual(['0:one:ok', '1:two:ok']);
        expect((await credits.balanceOf(who))).toEqual(expect.objectContaining({ balance: 600, reserved: 0 }));
        const conversation = await ds.getRepository(AiMessage).find({ where: { run_id: paused.id }, order: { id: 'ASC' } });
        expect(conversation.map(m => m.kind)).toEqual(['message', 'run_pause']);
        expect(conversation[1].content).toBe('We stopped because you reached 50% of your credits. Shall we continue or close here?');

        // Only a paused run can be continued (a second "continue" is a conflict)
        const continued = await service.continue(viewerOf('budget'), paused.id, {}, systemContext());
        expect(continued.run).toEqual(expect.objectContaining({ status: 'queued', budget_override: true, resumes: 1 }));
        await expect(service.continue(viewerOf('budget'), paused.id, {}, systemContext())).rejects.toMatchObject({ code: 'not_paused' });
        const done = await drain(paused.id);
        expect(done).toEqual(expect.objectContaining({ status: 'completed', output: '4', credits: 800 }));
        expect(await stepsOf(done.id)).toEqual(['0:one:ok', '1:two:ok', '2:three:ok', '3:four:ok']);
        expect((await runs.stepsOf(done.id)).map(step => step.credits)).toEqual([200, 200, 200, 200]);

        // No credits left: a paused run cannot go on (402 with the credits)
        await credits.adjust(who, -200, 'test: spend the rest', 'admin', `${run}-drain`);
        const broke = await start('budget', define('broke', async (o) => (await o.runAgent(agent('five'), 'x')).text));
        const out = await drain(broke.run.id);
        expect(out).toEqual(expect.objectContaining({ status: 'paused', pause_reason: 'budget' }));
        const refused = await service.continue(viewerOf('budget'), out.id, {}, systemContext()).catch(e => e);
        expect(refused).toBeInstanceOf(AgentRunError);
        expect(refused).toEqual(expect.objectContaining({ code: 'no_credits', data: { balance: 0, reserved: 0, available: 0 } }));
    });

    it('the percent of the plan of the owner (plan_limits) wins over the configuration', async () => {
        const { insertId } = await ds.query("INSERT INTO plans (code, name) VALUES (?, 'Pause plan')", [`pause-${run}`]);
        planIds.push(insertId);
        await ds.query('INSERT INTO plan_limits (plan_id, metric, limit_value) VALUES (?, ?, 20)', [insertId, PAUSE_AT_PERCENT_METRIC]);
        await getPlanCatalog().invalidate();
        const who = userOwner(userOf('planned'));
        await ds.query("INSERT INTO subscriptions (user_id, plan_code, status, current_owner, current_period_start, current_period_end) VALUES (?, ?, 'active', ?, ?, ?)",
            [who.id, `pause-${run}`, who.id, new Date(), new Date(Date.now() + 86_400_000)]);
        await give(who, 2000);
        const name = define('planned', async (o) => (await o.pipeline([{ agent: agent('one') }, { agent: agent('two') }], 'x')).pop().text);
        fake.reply(used('1'));
        // AI.CREDITS.PAUSE_AT_PERCENT is 90; the plan says 20 (400 of 2000): the first call fits, and after its 200 the
        // worst case of the next one (its bytes, 16 per message, 64 per call and its max_tokens) would pass it
        const paused = await drain((await start('planned', name)).run.id);
        expect(paused).toEqual(expect.objectContaining({ status: 'paused', pause_reason: 'budget' }));
        expect(JSON.parse(paused.pause_detail!).percent).toBe(20);
        expect(await stepsOf(paused.id)).toEqual(['0:one:ok']);
        // Close: the partial result is its answer (the last agent answer)
        const closed = await service.close(viewerOf('planned'), paused.id, systemContext());
        expect(closed.run).toEqual(expect.objectContaining({ status: 'completed', is_partial: true, close_reason: 'closed', output: '1' }));
        await expect(service.close(viewerOf('planned'), paused.id, systemContext())).rejects.toMatchObject({ code: 'not_paused' });
        expect((await ds.getRepository(AiMessage).find({ where: { run_id: paused.id }, order: { id: 'ASC' } })).map(m => m.kind))
            .toEqual(['message', 'run_pause', 'run_decision', 'run_partial']);
    });

    it('approval and questions: continue with the decision (the tool runs once, with its idempotency key) or the answer', async () => {
        const execute = jest.fn(async (_args: any, context: any) => ({ done: true, key: context.idempotencyKey }));
        const refund: AITool = { definition: { name: 'issue_refund', description: 'Pays back', parameters: { type: 'object' } }, sideEffects: true, execute };
        const name = define('approve', async (o, input) => {
            const answer = await o.runAgent({ ...agent('payer'), tools: [refund] }, String(input.text));
            const confirm = await o.askUser('Send the receipt by email?');
            return `${answer.text} / ${confirm}`;
        });
        fake.reply({ toolCalls: [{ id: 'pay-1', name: 'issue_refund', arguments: { amount: 5 } }] }, 'Refunded.');
        const paused = await drain((await start('alice', name, { text: 'refund me' })).run.id);
        expect(paused.pause_reason).toBe('approval');
        expect(JSON.parse(paused.pause_detail!)).toEqual({ step: 0, agent: 'payer', tool: 'issue_refund', arguments: { amount: 5 } });
        await expect(service.continue(viewerOf('alice'), paused.id, {}, systemContext())).rejects.toMatchObject({ code: 'invalid' });
        await expect(service.continue(viewerOf('bob'), paused.id, { approve: true }, systemContext())).rejects.toMatchObject({ code: 'not_found' });
        await service.continue(viewerOf('alice'), paused.id, { approve: true }, systemContext());
        const asking = await drain(paused.id);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0][1].idempotencyKey).toBe(`${paused.id}:0:pay-1`);
        expect(asking).toEqual(expect.objectContaining({ status: 'paused', pause_reason: 'user' }));
        await expect(service.continue(viewerOf('alice'), paused.id, { answer: '  ' }, systemContext())).rejects.toMatchObject({ code: 'invalid' });
        await service.continue(viewerOf('alice'), paused.id, { answer: 'yes' }, systemContext());
        const done = await drain(paused.id);
        expect(done).toEqual(expect.objectContaining({ status: 'completed', output: 'Refunded. / yes' }));
        expect(execute).toHaveBeenCalledTimes(1);
        expect((await ds.getRepository(AiMessage).find({ where: { run_id: done.id }, order: { id: 'ASC' } })).map(m => `${m.kind}:${m.content}`)).toEqual([
            'message:refund me', expect.stringMatching(/^run_pause:We stopped before "issue_refund"/), 'run_decision:Approve issue_refund',
            'run_pause:We need your answer to go on: Send the receipt by email?', 'run_decision:yes', 'message:Refunded. / yes',
        ]);

        // A rejection: the model is told, the tool never runs
        fake.reply({ toolCalls: [{ id: 'pay-2', name: 'issue_refund' }] }, 'Not refunded.');
        const second = await drain((await start('alice', name, { text: 'again' })).run.id);
        await service.continue(viewerOf('alice'), second.id, { approve: false }, systemContext());
        expect((await drain(second.id)).pause_reason).toBe('user');
        expect(execute).toHaveBeenCalledTimes(1);
        expect((await runs.stepsOf(second.id))[0].toolCalls[0].status).toBe('rejected');
    });

    it('cancel: a queued run ends at once, a running one at its next step, a paused one now; an ended run cannot be canceled', async () => {
        const name = define('cancel', async (o) => (await o.pipeline([{ agent: agent('a') }, { agent: agent('b') }, { agent: agent('c') }], 'x')).pop().text,
                            steps => `partial of ${steps.length} step(s)`);
        // Queued: its job is canceled with it
        const queued = await start('alice', name);
        const canceled = await service.cancel(viewerOf('alice'), queued.run.id, systemContext());
        expect(canceled.run).toEqual(expect.objectContaining({ status: 'completed', is_partial: true, close_reason: 'canceled', output: 'partial of 0 step(s)' }));
        expect((await new JobRepository().findJob(queued.run.job_id!))!.status).toBe('canceled');
        await expect(service.cancel(viewerOf('alice'), queued.run.id, systemContext())).rejects.toMatchObject({ code: 'finished' });

        // Running: it stops at its next step and keeps what it did
        fake.setHandler(request => `answer of ${request.system}`);
        const running = await start('alice', name);
        fake.hold(fake.arrived + 1);
        const working = drain(running.run.id);
        while ((await ds.getRepository(AiRun).findOneByOrFail({ id: running.run.id })).status !== 'running') await sleep(10);
        const asked = await service.cancel(viewerOf('alice'), running.run.id, systemContext());
        expect(asked.run).toEqual(expect.objectContaining({ status: 'running', cancel_requested: true }));
        fake.release();
        const stopped = await working;
        expect(stopped).toEqual(expect.objectContaining({ status: 'completed', is_partial: true, close_reason: 'canceled', output: 'partial of 1 step(s)' }));
        expect(await stepsOf(stopped.id)).toEqual(['0:a:ok']);
        expect((await ds.getRepository(AiMessage).find({ where: { run_id: stopped.id }, order: { id: 'ASC' } })).map(m => m.kind))
            .toEqual(['message', 'run_decision', 'run_partial']);

        // Paused (here: a question)
        const asking = define('ask', async (o) => o.askUser('Which one?'));
        const paused = await drain((await start('alice', asking)).run.id);
        expect((await service.cancel(viewerOf('alice'), paused.id, systemContext())).run.close_reason).toBe('canceled');
    });

    it('the worker does nothing with a job that is not the one of the run, and fails a run whose agent run is not registered', async () => {
        const name = define('ghost', async () => 'never');
        const started = await start('alice', name);
        const executor = new AgentRunExecutor();
        const context = { jobId: -1, type: AGENT_RUN_JOB, queue: 'default', attempt: 1, maxAttempts: 5, isLastAttempt: false };
        await executor.handle({ runId: started.run.id }, context);
        await executor.handle({ runId: 'does-not-exist' }, context);
        await executor.handle({} as any, context);
        expect((await ds.getRepository(AiRun).findOneByOrFail({ id: started.run.id })).status).toBe('queued');
        unregisterAgentRun(name);
        const failed = await drain(started.run.id);
        expect(failed).toEqual(expect.objectContaining({ status: 'failed', error_message: expect.stringContaining('is not registered in this process') }));
        // A run asked to cancel before a worker took it ends canceled when the worker takes it
        const later = await start('alice', define('later', async () => 'x'));
        await runs.requestCancel(later.run.id);
        expect((await drain(later.run.id))).toEqual(expect.objectContaining({ status: 'completed', close_reason: 'canceled' }));
    });

    it('the job of the stuck runs: no run stays open (orphans fail, stalled ones pause, a live worker is left alone)', async () => {
        const name = define('stuck', async () => 'x');
        const old = new Date(Date.now() - 2 * 3_600_000);
        const jobsOf = async (id: string) => (await ds.getRepository(AiRun).findOneByOrFail({ id })).job_id!;
        const age = (id: string) => ds.query('UPDATE ai_runs SET updated_date = ? WHERE id = ?', [old, id]);

        // Its job died during the last attempt (the lease ended): it fails with the reason
        const orphan = (await start('alice', name)).run.id;
        await ds.query("UPDATE ai_runs SET status = 'running' WHERE id = ?", [orphan]);
        await ds.query("UPDATE jobs SET status = 'dead', last_error = 'the worker stopped answering during the last attempt (lease expired)' WHERE id = ?", [await jobsOf(orphan)]);
        await age(orphan);
        // Its job does not exist
        const lost = (await start('alice', name)).run.id;
        await ds.query('UPDATE ai_runs SET job_id = NULL WHERE id = ?', [lost]);
        await age(lost);
        // Asked to cancel, and its job ended
        const canceling = (await start('alice', name)).run.id;
        await ds.query("UPDATE ai_runs SET cancel_requested = 1 WHERE id = ?", [canceling]);
        await ds.query("UPDATE jobs SET status = 'canceled' WHERE id = ?", [await jobsOf(canceling)]);
        await age(canceling);
        // Nobody takes its job (the queue is off): it pauses as stalled and its job is canceled
        const stalled = (await start('alice', name)).run.id;
        await age(stalled);
        // A worker works on it now: never touched
        const alive = (await start('alice', name)).run.id;
        await ds.query("UPDATE ai_runs SET status = 'running' WHERE id = ?", [alive]);
        await ds.query("UPDATE jobs SET status = 'running', locked_until = ? WHERE id = ?", [new Date(Date.now() + 600_000), await jobsOf(alive)]);
        await age(alive);

        const result = await superviseAgentRuns();
        expect(result.failed).toBeGreaterThanOrEqual(2);
        expect(result.closed).toBeGreaterThanOrEqual(1);
        expect(result.paused).toBeGreaterThanOrEqual(1);
        const state = async (id: string) => ds.getRepository(AiRun).findOneByOrFail({ id });
        expect(await state(orphan)).toEqual(expect.objectContaining({ status: 'failed', error_message: expect.stringContaining('lease expired') }));
        expect(await state(lost)).toEqual(expect.objectContaining({ status: 'failed', error_message: 'the job of the run does not exist' }));
        expect(await state(canceling)).toEqual(expect.objectContaining({ status: 'completed', close_reason: 'canceled' }));
        expect(await state(stalled)).toEqual(expect.objectContaining({ status: 'paused', pause_reason: 'stalled' }));
        expect((await new JobRepository().findJob(await jobsOf(stalled)))!.status).toBe('canceled');
        expect((await state(alive)).status).toBe('running');
        // The stalled run goes on when its owner continues it
        await service.continue(viewerOf('alice'), stalled, {}, systemContext());
        expect((await drain(stalled)).status).toBe('completed');
        // The live one ends when its worker is back
        await ds.query("UPDATE jobs SET status = 'running', locked_until = ? WHERE id = ?", [new Date(Date.now() - 1000), await jobsOf(alive)]);
        expect((await drain(alive)).status).toBe('completed');
        // Nothing of this suite is left open
        const open = await ds.getRepository(AiRun).count({ where: { user_id: Like(`${run}-%`), status: In(['queued', 'running']), created_date: MoreThanOrEqual(startedAt) } });
        expect(open).toBe(0);
    });
});
