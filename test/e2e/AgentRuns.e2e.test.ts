import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { CreditLedgerEntry, CreditLot, CreditReservation, CreditWallet } from '@TenshiJS/entity/CreditRecords';
import { AiConversation, AiMessage, AiRun, AiRunStep, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { AITool } from '@TenshiJS/ai/tools/ToolLoop';
import { registerAgentRun, unregisterAgentRun } from '@TenshiJS/ai/agents/AgentRuns';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { setRunRules } from '@TenshiJS/ai/agents/RunRules';
import { registerRunRules } from '@TenshiJS/builtin/ai/services/RunRulesHooks';
import { signAccessToken } from '../support/http';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useAnalystRole } from '../support/rbac';

/*
    F1 end to end: the routes of the runs of agents (start, list, state, events, continue, close,
    cancel) with the fake provider, the durable queue and the AI credits. The progress as
    Server-Sent Events, the pause at the percent of the credits with its generic message and its
    actions, the 402 with the credits, the approval of a tool, the roles and the audit.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the credits are on in this process
config.MODULES.credits = true;
const run = newRunId();
const MODEL = `fake-${run}`;
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const ANALYST_ROLE = 'd4218228-306b-4aba-a282-6702242c2107';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const nameOf = (short: string) => `${run}-${short}`;

/** The Server-Sent Events of a response, in order. */
function eventsOf(text: string): Array<{ event: string; id: string | null; data: any }> {
    return text.split('\n\n').filter(block => /^event: /m.test(block)).map(block => ({
        event: block.match(/^event: (.+)$/m)![1],
        id: block.match(/^id: (.+)$/m)?.[1] ?? null,
        data: JSON.parse(block.match(/^data: (.+)$/m)![1]),
    }));
}

describeWithDb('e2e: the runs of agents (queue, events, pauses, credits, approvals, audit)', () => {
    useAnalystRole();
    let app: Express;
    const api = () => request(app);
    const fake = new FakeProvider({ model: MODEL });
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    let keys = 0;
    const adjust = (who: string, amount: number) => api().post(`/credits/wallets/user/${ids[who]}/adjust`).set(as('root'))
        .set('Idempotency-Key', `${run}-key-${++keys}`).send({ amount, reason: 'test credits' });
    const used = (text: string) => ({ text, usage: { inputTokens: 100, outputTokens: 100 } });
    const runOf = async (who: string, id: string) => (await api().get(`/ai/runs/${id}`).set(as(who))).body.data;
    /** The events of a run while the worker runs it. */
    const follow = async (who: string, id: string, query: string = '') => {
        const stream = api().get(`/ai/runs/${id}/events${query}`).set(as(who)).buffer(true).parse((response, callback) => {
            let text = '';
            response.on('data', (chunk: Buffer) => { text += chunk.toString(); });
            response.on('end', () => callback(null, text));
        });
        const [res] = await Promise.all([stream, worker.runUntilIdle()]);
        return { res, events: eventsOf(String(res.body)) };
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.MODULES.ai = true;
        config.AI.AGENTS.EVENTS_POLL_MS = 50;
        // At these test prices a call holds hundreds of credits: no cap per run here (AIAgents.e2e tests the cap)
        config.AI.AGENTS.DEFAULT_MAX_CREDITS = 0;
        resetAI();
        AIProviderFactory.useProvider(fake);
        app = await createApp();
        // The numbers of the pauses here count on short system prompts: no block of the rules (AIAgents.e2e tests the rules in a run)
        setRunRules(null);
        const ds = await Database.getInstance();
        await ds.query('INSERT INTO ai_credit_rates (provider, model, input_per_million, output_per_million) VALUES (?, ?, ?, ?)', ['fake', MODEL, 1_000_000, 1_000_000]);
        for (const who of ['alice', 'bob']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        // A real user with a role that has no AI module
        tokens.analyst = signAccessToken({ id: ids.alice, email: emailOf('alice'), role: ANALYST_ROLE });
        expect((await adjust('bob', 1_000_000)).status).toBe(200);

        registerAgentRun({ name: nameOf('pair'), readInput: (body: any) => body, describeInput: () => 'two steps',
            run: async (o) => (await o.pipeline([{ agent: { name: 'one', role: 'ONE', maxTokens: 100 } }, { agent: { name: 'two', role: 'TWO', maxTokens: 100 } }], 'x')).pop()!.text });
        const refund: AITool = { definition: { name: 'issue_refund', description: 'Pays back', parameters: { type: 'object' } }, sideEffects: true, execute: () => ({ ok: true }) };
        registerAgentRun({ name: nameOf('approve'), readInput: (body: any) => body,
            run: async (o) => (await o.runAgent({ name: 'payer', role: 'PAY', tools: [refund], maxTokens: 100 }, 'refund')).text });
    });

    afterAll(async () => {
        unregisterAgentRun(nameOf('pair'));
        unregisterAgentRun(nameOf('approve'));
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const runs = await ds.getRepository(AiRun).find({ where: { user_id: In(userIds) } });
        if (runs.length > 0) {
            await ds.getRepository(AiRunStep).delete({ run_id: In(runs.map(r => r.id)) });
            for (const item of runs) await ds.query('DELETE FROM jobs WHERE type = ? AND payload LIKE ?', ['ai.run', `%${item.id}%`]);
            await ds.getRepository(AiRun).delete({ id: In(runs.map(r => r.id)) });
        }
        const conversations = await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } });
        if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
        await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        const wallets = (await ds.getRepository(CreditWallet).find({ where: { owner_id: In(userIds) } })).map(w => w.id);
        if (wallets.length > 0) {
            await ds.getRepository(CreditLedgerEntry).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditReservation).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditLot).delete({ wallet_id: In(wallets) });
            await ds.getRepository(CreditWallet).delete({ id: In(wallets) });
        }
        await ds.query('DELETE FROM ai_credit_rates WHERE model = ?', [MODEL]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        config.AI.AGENTS.EVENTS_POLL_MS = 500;
        config.AI.AGENTS.DEFAULT_MAX_CREDITS = 50;
        registerRunRules();
        config.AI.CREDITS.PAUSE_AT_PERCENT = 90;
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    // The role of the agent (3.1.22: the block of the rules of the company follows it in the system prompt)
    beforeEach(() => fake.setHandler(request => `answer of ${(request.system ?? '').split('\n')[0]}`));

    it('start, follow its events (step... then done), read it and list it; only its owner follows it', async () => {
        const started = await api().post('/ai/runs').set(as('bob')).send({ agent: nameOf('pair'), input: {} });
        expect(started.status).toBe(200);
        expect(started.body.info).toContain('GET /ai/runs/{id}/events');
        expect(started.body.data).toEqual(expect.objectContaining({ status: 'queued', pause: null, steps: [], conversation_id: expect.any(String) }));
        const id = started.body.data.id;
        expect((await api().get(`/ai/runs/${id}/events`).set(as('alice'))).status).toBe(404);

        const { res, events } = await follow('bob', id);
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toContain('text/event-stream');
        expect(events.filter(e => e.event === 'step').map(e => `${e.id}:${e.data.agent}:${e.data.status}`)).toEqual(['0:one:ok', '1:two:ok']);
        const done = events[events.length - 1];
        expect(done.event).toBe('done');
        expect(done.data).toEqual(expect.objectContaining({ id, status: 'completed', output: 'answer of TWO', credits: expect.any(Number) }));

        // A run that ended: its steps after ?after= and the end at once
        const again = await follow('bob', id, '?after=0');
        expect(again.events.map(e => e.event)).toEqual(['step', 'done']);
        const state = await runOf('bob', id);
        expect(state.steps.map((s: any) => `${s.index}:${s.kind}:${s.status}`)).toEqual(['0:agent:ok', '1:agent:ok']);
        expect(state.steps[0].credits).toBeGreaterThan(0);

        const list = await api().get('/ai/runs?status=completed&size=5').set(as('bob'));
        expect(list.status).toBe(200);
        expect(list.body.data.map((r: any) => r.id)).toContain(id);
        expect(list.body.pagination).toEqual(expect.objectContaining({ page: 1, size: 5 }));
        expect((await api().get('/ai/runs').set(as('alice'))).body.data).toEqual([]);
        expect((await api().get('/ai/runs?status=sleeping').set(as('bob'))).status).toBe(400);
        // The super admin reads every run
        expect((await api().get(`/ai/runs/${id}`).set(as('root'))).status).toBe(200);
    });

    it('a run without credits for its calls pauses; at the percent it pauses with the generic message; continue goes on; with no credits 402', async () => {
        // alice has 1000 credits and her plan has no percent of its own: the configuration says 50
        config.AI.CREDITS.PAUSE_AT_PERCENT = 50;
        expect((await adjust('alice', 1000)).status).toBe(200);
        fake.setHandler(null);
        // The first call uses 400; the second one (its estimate) would pass 50 %: the run pauses before it
        fake.reply({ text: '1', usage: { inputTokens: 300, outputTokens: 100 } }, used('2'));
        const id = (await api().post('/ai/runs').set(as('alice')).send({ agent: nameOf('pair'), input: {} })).body.data.id;
        const { events } = await follow('alice', id);
        expect(events.filter(e => e.event === 'step').map(e => e.data.agent)).toEqual(['one']);
        const pause = events[events.length - 1];
        expect(pause.event).toBe('pause');
        expect(pause.data.pause).toEqual(expect.objectContaining({
            reason: 'budget', message: 'We stopped because you reached 50% of your credits. Shall we continue or close here?',
            actions: [{ action: 'continue', body: null }, { action: 'close', body: null }],
        }));
        expect((await api().get('/me/credits').set(as('alice'))).body.data).toEqual(expect.objectContaining({ reserved: 0, available: 600 }));
        // Only a paused run is closed; continue goes on past the percent
        const continued = await api().post(`/ai/runs/${id}/continue`).set(as('alice')).send({});
        expect(continued.status).toBe(200);
        expect(continued.body.data.status).toBe('queued');
        expect((await api().post(`/ai/runs/${id}/close`).set(as('alice'))).status).toBe(409);
        await worker.runUntilIdle();
        expect(await runOf('alice', id)).toEqual(expect.objectContaining({ status: 'completed', output: '2' }));

        // The credits run out: the next run pauses and continue answers 402 with the credits
        expect((await adjust('alice', -400)).status).toBe(200);
        const broke = (await api().post('/ai/runs').set(as('alice')).send({ agent: nameOf('pair'), input: {} })).body.data.id;
        await worker.runUntilIdle();
        expect((await runOf('alice', broke)).pause.reason).toBe('budget');
        const refused = await api().post(`/ai/runs/${broke}/continue`).set(as('alice')).send({});
        expect(refused.status).toBe(402);
        expect(refused.body.info).toContain('no AI credits left');
        expect(refused.body.data).toEqual({ reason: 'insufficient_credits', balance: 0, reserved: 0, available: 0 });
        // Close keeps the partial result (none here) and ends it
        const closed = await api().post(`/ai/runs/${broke}/close`).set(as('alice'));
        expect(closed.body.data).toEqual(expect.objectContaining({ status: 'completed', is_partial: true, close_reason: 'closed' }));
        config.AI.CREDITS.PAUSE_AT_PERCENT = 90;
    });

    it('an approval: continue needs the decision; cancel ends a run with its partial result; a failed run ends the events with "error"', async () => {
        fake.setHandler(null);
        fake.reply({ toolCalls: [{ id: 'p-1', name: 'issue_refund' }] }, 'Refunded.');
        const id = (await api().post('/ai/runs').set(as('bob')).send({ agent: nameOf('approve'), input: {} })).body.data.id;
        await worker.runUntilIdle();
        const paused = await runOf('bob', id);
        expect(paused.pause).toEqual(expect.objectContaining({ reason: 'approval', detail: expect.objectContaining({ tool: 'issue_refund' }) }));
        expect(paused.pause.actions.map((a: any) => a.body)).toEqual([{ approve: true }, { approve: false }, null]);
        expect((await api().post(`/ai/runs/${id}/continue`).set(as('bob')).send({})).status).toBe(400);
        expect((await api().post(`/ai/runs/${id}/continue`).set(as('bob')).send({ approve: 'yes' })).status).toBe(400);
        expect((await api().post(`/ai/runs/${id}/continue`).set(as('alice')).send({ approve: true })).status).toBe(404);
        expect((await api().post(`/ai/runs/${id}/continue`).set(as('bob')).send({ approve: true })).status).toBe(200);
        await worker.runUntilIdle();
        expect((await runOf('bob', id)).output).toBe('Refunded.');

        // Cancel: queued ends at once; an ended run cannot be canceled
        const queued = (await api().post('/ai/runs').set(as('bob')).send({ agent: nameOf('pair'), input: {} })).body.data.id;
        const canceled = await api().post(`/ai/runs/${queued}/cancel`).set(as('bob'));
        expect(canceled.status).toBe(200);
        expect(canceled.body.data).toEqual(expect.objectContaining({ status: 'completed', is_partial: true, close_reason: 'canceled' }));
        expect((await api().post(`/ai/runs/${queued}/cancel`).set(as('bob'))).status).toBe(409);

        fake.reply({ error: new AIError('bad_request', 'The model refused the request') });
        const failing = (await api().post('/ai/runs').set(as('bob')).send({ agent: nameOf('pair'), input: {} })).body.data.id;
        const { events } = await follow('bob', failing);
        // 3.1.27: the person reads a normal sentence, never what the provider said (the row keeps it for the developer)
        expect(events[events.length - 1]).toEqual(expect.objectContaining({ event: 'error', data: expect.objectContaining({ message: 'The AI did not answer. Try again in a moment.' }) }));
    });

    it('start answers 400 without an agent or with an unknown one, 503 without the queue; a role without the AI module gets 403; every action is audited', async () => {
        expect((await api().post('/ai/runs').set(as('bob')).send({})).status).toBe(400);
        const unknown = await api().post('/ai/runs').set(as('bob')).send({ agent: 'does-not-exist' });
        expect(unknown.status).toBe(400);
        expect(unknown.body.info).toContain('no agent run with that name');
        expect((await api().post('/ai/runs').set(as('bob')).send({ agent: 'draft-verify-refine', input: {} })).status).toBe(400);
        config.MODULES.queue = false;
        try {
            expect((await api().post('/ai/runs').set(as('bob')).send({ agent: nameOf('pair'), input: {} })).status).toBe(503);
        } finally {
            config.MODULES.queue = true;
        }
        expect((await api().post('/ai/runs').set(as('analyst')).send({ agent: nameOf('pair') })).status).toBe(403);
        expect((await api().post('/ai/runs/x/cancel').set(as('analyst'))).status).toBe(403);

        const ds = await Database.getInstance();
        const actions = (await ds.getRepository(AuditLog).find({ where: { actor_id: In([ids.alice, ids.bob]), created_date: MoreThanOrEqual(startedAt) } }))
            .map(row => row.action);
        expect(actions).toEqual(expect.arrayContaining(['ai_run.started', 'ai_run.continued', 'ai_run.closed', 'ai_run.canceled']));
    });
});
