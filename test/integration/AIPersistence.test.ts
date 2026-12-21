import { randomUUID } from 'crypto';
import { DataSource, In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { AI_ENTITIES, AiUsage, AiRun, AiRunStep, AiConversation, AiMessage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { getAIClient, resetAI } from '@TenshiJS/ai/AI';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { Orchestrator } from '@TenshiJS/ai/agents/Orchestrator';
import { Verifiers } from '@TenshiJS/ai/agents/Verifiers';
import { DatabaseRunStore, RunRepository } from '@TenshiJS/ai/agents/RunRepository';
import { RunLeaseLostError } from '@TenshiJS/ai/agents/RunErrors';
import { ConversationStore } from '@TenshiJS/ai/memory/ConversationStore';
import { UsageRepository } from '@TenshiJS/ai/usage/UsageRepository';
import { useCreditMeter } from '@TenshiJS/ai/usage/CreditMeter';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { describeWithDb, newRunId } from '../support/testEnv';

const run = newRunId();
const config = ConfigManager.getInstance().getConfig();
const alice = `${run}-alice`;
const bob = `${run}-bob`;

describeWithDb('AI persistence on MariaDB: usage accounting, run traces and chat memory', () => {
    let dataSource: DataSource;

    beforeAll(async () => {
        dataSource = await Database.getInstance([...AI_ENTITIES]);
    });

    beforeEach(() => resetAI());

    afterAll(async () => {
        const runs = await dataSource.getRepository(AiRun).find({ where: { user_id: Like(`${run}-%`) } });
        if (runs.length > 0) {
            await dataSource.getRepository(AiRunStep).delete({ run_id: In(runs.map(r => r.id)) });
            await dataSource.getRepository(AiRun).delete({ id: In(runs.map(r => r.id)) });
        }
        const conversations = await dataSource.getRepository(AiConversation).find({ where: { user_id: Like(`${run}-%`) } });
        if (conversations.length > 0) {
            await dataSource.getRepository(AiMessage).delete({ conversation_id: In(conversations.map(c => c.id)) });
            await dataSource.getRepository(AiConversation).delete({ id: In(conversations.map(c => c.id)) });
        }
        await dataSource.getRepository(AiUsage).delete({ user_id: Like(`${run}-%`) });
        resetAI();
        await Database.closeConnection();
    });

    it('records every call in ai_usage (also the failed ones), with cost and without the prompt, and sums it per user', async () => {
        config.AI.PRICES = { 'fake-chat': { INPUT_PER_MILLION: 1000, OUTPUT_PER_MILLION: 2000 } };
        try {
            AIProviderFactory.useProvider(new FakeProvider({ replies: [
                { text: 'answer', usage: { inputTokens: 10, outputTokens: 5 } },
                { error: new AIError('timeout', 'slow') },
            ] }));
            const client = getAIClient('default');
            await client.chat({ messages: [{ role: 'user', content: 'private text of alice' }] }, { purpose: 'chat', userId: alice });
            await expect(client.chat({ messages: [{ role: 'user', content: 'x' }] }, { purpose: 'chat', userId: alice })).rejects.toMatchObject({ code: 'timeout' });
            await client.embed(['one', 'two'], { purpose: 'embed', userId: alice });
            await client.chat({ messages: [{ role: 'user', content: 'y' }] }, { purpose: 'chat', userId: bob });
        } finally {
            config.AI.PRICES = {};
        }

        const rows = await dataSource.getRepository(AiUsage).find({ where: { user_id: alice }, order: { id: 'ASC' } });
        expect(rows).toHaveLength(3);
        expect(rows[0]).toEqual(expect.objectContaining({ purpose: 'chat', operation: 'chat', provider: 'fake', model: 'fake-chat', profile: 'default',
            input_tokens: 10, output_tokens: 5, total_tokens: 15, cost_usd: 0.02, status: 'ok', error_code: null }));
        expect(rows[1]).toEqual(expect.objectContaining({ status: 'error', error_code: 'timeout', total_tokens: 0 }));
        expect(rows[2]).toEqual(expect.objectContaining({ operation: 'embed', model: 'fake-hashing-embeddings' }));
        expect(JSON.stringify(rows)).not.toContain('private text');

        const usage = new UsageRepository();
        const ofAlice = { userId: alice, organizationId: null };
        expect(await usage.totals(ofAlice)).toEqual({ calls: 3, errors: 1, inputTokens: 10 + rows[2].input_tokens, outputTokens: 5,
                                                      totalTokens: 15 + rows[2].total_tokens, credits: 0, costUsd: 0.02, averageMs: expect.any(Number) });
        const page = await usage.page(ofAlice, 1, 2);
        expect(page.total).toBe(3);
        expect(page.rows.map(r => r.id)).toEqual([rows[2].id, rows[1].id]);
        expect((await usage.totals({ userId: bob, organizationId: null })).calls).toBe(1);
        expect((await usage.totals({ userId: null, organizationId: null })).calls).toBeGreaterThanOrEqual(4);
    });

    it('saves the organization of each call and the credits it was charged, and sums them by group and period (3.1.1)', async () => {
        const acme = randomUUID();
        const globex = randomUUID();
        AIProviderFactory.useProvider(new FakeProvider({ replies: [
            { text: 'a', usage: { inputTokens: 10, outputTokens: 2 } },
            { text: 'b', usage: { inputTokens: 20, outputTokens: 4 } },
            { text: 'c', usage: { inputTokens: 30, outputTokens: 6 } },
        ] }));
        useCreditMeter({ reserve: async () => ({ settle: async () => 7, release: async () => undefined }) });
        try {
            const client = getAIClient('default');
            await runWithTenant(acme, () => client.chat({ messages: [{ role: 'user', content: 'x' }] }, { purpose: 'chat', userId: alice }));
            await runWithTenant(acme, () => client.chat({ messages: [{ role: 'user', content: 'y' }] }, { purpose: 'rag:ask', userId: bob }));
            await runWithTenant(globex, () => client.chat({ messages: [{ role: 'user', content: 'z' }] }, { purpose: 'chat', userId: alice }));
        } finally {
            useCreditMeter(null);
        }
        const rows = await dataSource.getRepository(AiUsage).find({ where: { organization_id: In([acme, globex]) }, order: { id: 'ASC' } });
        expect(rows.map(r => [r.organization_id, r.credits])).toEqual([[acme, 7], [acme, 7], [globex, 7]]);

        const usage = new UsageRepository();
        const ofAcme = { userId: null, organizationId: acme };
        expect(await usage.totals(ofAcme)).toEqual(expect.objectContaining({ calls: 2, credits: 14, totalTokens: 36 }));
        expect((await usage.totals({ userId: alice, organizationId: acme })).calls).toBe(1);
        // The same credits: the one with more tokens first
        expect((await usage.summary(ofAcme, 'purpose')).map(r => [r.key, r.calls, r.credits])).toEqual([['rag:ask', 1, 7], ['chat', 1, 7]]);
        expect((await usage.summary(ofAcme, 'user')).map(r => r.key)).toEqual([bob, alice]);
        const days = await usage.summary(ofAcme, 'day');
        expect(days).toHaveLength(1);
        expect(days[0]).toEqual(expect.objectContaining({ calls: 2, credits: 14 }));
        expect(days[0].key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        // Alice in each organization: the same credits, the one with more tokens first (the rows without one are her calls of the first test)
        expect((await usage.summary({ userId: alice, organizationId: null }, 'organization'))
            .filter(r => r.key !== null).map(r => [r.key, r.credits])).toEqual([[globex, 7], [acme, 7]]);
        // A period that ends before the calls has none of them
        expect((await usage.totals({ ...ofAcme, to: new Date(Date.now() - 24 * 60 * 60 * 1000) })).calls).toBe(0);
        // Users that do not exist have no label; the readable groups need none
        expect((await usage.labels('user', [alice, null])).size).toBe(0);
        expect((await usage.labels('purpose', ['chat'])).size).toBe(0);
    });

    /** A run row taken by a worker with [token] (what the worker of the queue does before it runs it). */
    async function takenRun(name: string, token: string): Promise<{ runs: RunRepository; id: string }> {
        const runs = new RunRepository();
        const id = randomUUID();
        await runs.insertRun({ id, user_id: alice, name, status: 'queued', input: '{}', resumes: 0, job_id: 7 });
        expect(await runs.claim(id, 8, token)).toBe(false);
        expect(await runs.claim(id, 7, token)).toBe(true);
        return { runs, id };
    }

    it('saves the checkpoints of a run (ai_run_steps + the totals of ai_runs); only its owner (or the admin) reads it', async () => {
        AIProviderFactory.useProvider(new FakeProvider({ replies: ['a draft with far too many words', 'short draft'] }));
        const { runs, id } = await takenRun(`${run}-review`, 'token-a');
        const store = new DatabaseRunStore(runs, id, 'token-a');
        const options = { writer: { name: 'writer', role: 'Write.' }, input: 'Write something short', verifiers: [Verifiers.maxWords(3)], maxRounds: 3 };
        const orchestrator = new Orchestrator({ name: `${run}-review`, runId: id, userId: alice, store });
        const review = await orchestrator.reviseUntilApproved(options);
        expect(review).toEqual(expect.objectContaining({ approved: true, output: 'short draft', rounds: 2 }));
        const totals = orchestrator.totals();

        const stored = await runs.findOwned(id, { userId: alice, isAdmin: false });
        expect(stored).not.toBeNull();
        expect(stored!.run).toEqual(expect.objectContaining({ id, name: `${run}-review`, status: 'running', steps: 4, lease_token: 'token-a',
            input_tokens: totals.inputTokens, output_tokens: totals.outputTokens }));
        expect(stored!.steps.map(s => `${s.index}:${s.agent}:${s.kind}:${s.round}:${s.status}`)).toEqual([
            '0:writer:agent:1:ok', '1:max-words-3:verifier:1:rejected', '2:writer:agent:2:ok', '3:max-words-3:verifier:2:ok',
        ]);
        expect(stored!.steps[1].summary).toBe('it has 7 words; the maximum is 3');
        expect(stored!.steps[1].output).toEqual({ ok: false, problems: ['it has 7 words; the maximum is 3'] });
        expect(stored!.steps[0]).toEqual(expect.objectContaining({ provider: 'fake', model: 'fake-chat', input: 'Write something short' }));
        expect((stored!.steps[2].output as any).text).toBe('short draft');

        expect(await runs.findOwned(id, { userId: bob, isAdmin: false })).toBeNull();
        expect(await runs.findOwned(id, { userId: 'someone', isAdmin: true })).not.toBeNull();
        expect(await runs.findOwned('', { userId: alice, isAdmin: false })).toBeNull();

        // The model calls of the run carry its id in ai_usage
        const usage = await dataSource.getRepository(AiUsage).find({ where: { run_id: id } });
        expect(usage.map(u => u.purpose)).toEqual(['agent:writer', 'agent:writer']);

        // The same run again with its checkpoints: the same answer, no model call
        const replay = new Orchestrator({ name: `${run}-review`, runId: id, userId: alice, store, steps: stored!.steps });
        expect((await replay.reviseUntilApproved(options)).output).toBe('short draft');
        expect((await dataSource.getRepository(AiUsage).find({ where: { run_id: id } }))).toHaveLength(2);

        // A worker without the lease (another token) can never write a checkpoint
        await expect(new DatabaseRunStore(runs, id, 'token-b').save(stored!.steps[0], totals)).rejects.toThrow(RunLeaseLostError);
        // Only from the states it may come from
        expect(await runs.moveRun(id, ['paused'], { status: 'completed' })).toBe(false);
        expect(await runs.moveRun(id, ['running'], { status: 'completed', lease_token: null }, 'token-b')).toBe(false);
        expect(await runs.moveRun(id, ['running'], { status: 'completed', lease_token: null }, 'token-a')).toBe(true);
    });

    it('a failed step is saved as failed with its message (masked), and its run lists with the others of its owner', async () => {
        AIProviderFactory.useProvider(new FakeProvider({ replies: [{ error: new AIError('unavailable', 'The AI provider "fake" cannot be reached token=abc') }] }));
        const { runs, id } = await takenRun(`${run}-failing`, 'token-f');
        const orchestrator = new Orchestrator({ name: `${run}-failing`, runId: id, userId: alice, store: new DatabaseRunStore(runs, id, 'token-f') });
        await expect(orchestrator.runAgent({ name: 'writer', role: 'Write.' }, 'x')).rejects.toThrow('cannot be reached');
        const stored = await runs.findOwned(id, { userId: alice, isAdmin: false });
        expect(stored!.steps[0]).toEqual(expect.objectContaining({ status: 'failed', summary: 'The AI provider "fake" cannot be reached token=***' }));

        const page = await runs.page({ userId: alice, isAdmin: false }, 1, 50, null);
        expect(page.rows.map(r => r.id)).toEqual(expect.arrayContaining([id]));
        expect(page.total).toBe(page.rows.length);
        expect((await runs.page({ userId: alice, isAdmin: false }, 1, 50, 'paused')).rows).toEqual([]);
        expect((await runs.page({ userId: bob, isAdmin: false }, 1, 50, null)).total).toBe(0);
        expect(await runs.findForWorker(id)).toEqual(expect.objectContaining({ id, status: 'running' }));
        expect(await runs.requestCancel(id)).toBe(true);
        expect((await runs.findForWorker(id))!.cancel_requested).toBeTruthy();
    });

    it('keeps the conversations of each user (memory): history in order, hidden from other users', async () => {
        const store = new ConversationStore();
        const conversation = await store.create(alice, '  First   question about invoices  ', 'default');
        expect(conversation.title).toBe('First question about invoices');
        expect(conversation.id).toMatch(/^[0-9a-f-]{36}$/);

        const [q1, a1, q2] = await store.append(conversation.id, [
            { role: 'user', content: 'q1' },
            { role: 'assistant', content: 'a1', usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 }, model: 'fake-chat' },
            { role: 'user', content: 'q2' },
        ]);
        // 3.1.18: every message (no silent cut), the ones after a summary, and the ones before a question asked again
        expect((await store.history(conversation.id, null)).map(m => m.content)).toEqual(['q1', 'a1', 'q2']);
        expect(await store.history(conversation.id, q1)).toEqual([{ role: 'assistant', content: 'a1' }, { role: 'user', content: 'q2' }]);
        expect(await store.history(conversation.id, q1, q2)).toEqual([{ role: 'assistant', content: 'a1' }]);
        expect(await store.history(conversation.id, null, a1)).toEqual([{ role: 'user', content: 'q1' }]);
        expect(await store.history(conversation.id, q2)).toEqual([]);
        const messages = await store.messagesOf(conversation.id);
        expect(messages.map(m => `${m.role}:${m.content}`)).toEqual(['user:q1', 'assistant:a1', 'user:q2']);
        expect(messages[1]).toEqual(expect.objectContaining({ input_tokens: 3, output_tokens: 2, model: 'fake-chat' }));

        expect(await store.findOwned(conversation.id, { userId: bob, isAdmin: false })).toBeNull();
        expect((await store.findOwned(conversation.id, { userId: alice, isAdmin: false }))?.id).toBe(conversation.id);
        expect(await store.findOwned(conversation.id, { userId: 'someone', isAdmin: true })).not.toBeNull();
        expect(await store.findOwned('', { userId: alice, isAdmin: false })).toBeNull();
        // Utf8mb4 everywhere: emojis and every language survive
        await store.append(conversation.id, [{ role: 'user', content: '¿Qué tal? 日本語 🚀' }]);
        expect((await store.history(conversation.id, q2))[0].content).toBe('¿Qué tal? 日本語 🚀');

        // The moments of a run are in the conversation, but only the chat and the partial answers are history for a model
        await store.append(conversation.id, [
            { role: 'assistant', kind: 'run_pause', runId: 'r-1', content: 'We stopped' },
            { role: 'user', kind: 'run_decision', runId: 'r-1', content: 'Close' },
            { role: 'assistant', kind: 'run_partial', runId: 'r-1', content: 'partial answer' },
        ]);
        expect((await store.history(conversation.id, q2)).map(m => m.content)).toEqual(['¿Qué tal? 日本語 🚀', 'partial answer']);

        // 3.1.18: a summary up to a1: the model reads it instead of q1 and a1, and its credits add up
        const summarized = await store.summarize(conversation, 'The user asked about invoices.', a1, 3);
        expect(summarized).toEqual(expect.objectContaining({ summary: 'The user asked about invoices.', summary_until_id: a1, summary_credits: 3 }));
        await store.summarize(summarized, 'Invoices, again.', q2, 2);
        const read = await store.findOwned(conversation.id, { userId: alice, isAdmin: false });
        expect(read).toEqual(expect.objectContaining({ summary: 'Invoices, again.', summary_until_id: q2, summary_credits: 5 }));
        expect(read!.summarized_date).not.toBeNull();
        const all = await store.messagesOf(conversation.id);
        expect(all.slice(-3).map(m => `${m.kind}:${m.run_id}`)).toEqual(['run_pause:r-1', 'run_decision:r-1', 'run_partial:r-1']);
        expect(all[0]).toEqual(expect.objectContaining({ kind: 'message', run_id: null }));
        // A conversation longer than the limit shows its end (what was just said), not its beginning
        expect((await store.messagesOf(conversation.id, 2)).map(m => m.kind)).toEqual(['run_decision', 'run_partial']);
    });
});
