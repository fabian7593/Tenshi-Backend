import ConfigManager from '@TenshiJS/config/ConfigManager';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { AICreditsError, AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { MemoryUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { AgentDefinition, runAgent } from '@TenshiJS/ai/agents/Agent';
import { Orchestrator, OrchestratorOptions, defaultReviseInput } from '@TenshiJS/ai/agents/Orchestrator';
import { MemoryRunStore, RunStep, lastAgentText, summarize } from '@TenshiJS/ai/agents/RunStore';
import { RunLeaseLostError, RunPausedError, RunReplayError, RunStoppedError } from '@TenshiJS/ai/agents/RunErrors';
import { answerOf } from '@TenshiJS/ai/agents/AgentRunExecutor';
import { CRITIC_SCHEMA, Verifiers, codeVerifier, countWords, llmCritic } from '@TenshiJS/ai/agents/Verifiers';
import { AITool } from '@TenshiJS/ai/tools/ToolLoop';
import { DRAFTER, REFINER, draftTask, draftVerifiers } from '@TenshiJS/builtin/ai/agents/DraftVerifyRefine';
import { prompts } from '@TenshiJS/ai/prompts/PromptRegistry';
import { validateJsonSchema } from '@TenshiJS/ai/json/JsonSchema';
import { sampleFromSchema } from '@TenshiJS/ai/providers/FakeProvider';

/*
    The agents and the orchestrator (every step is a checkpoint, a run goes on from it). The
    checkpoints are kept in memory here; the database store and the queue are in the integration
    and e2e suites.
*/

/** An orchestrator whose every profile answers with [fake], its checkpoints in memory. */
function orchestratorWith(fake: FakeProvider, extra: Partial<OrchestratorOptions> = {}, store: MemoryRunStore = new MemoryRunStore('test-run')) {
    const usage = new MemoryUsageRecorder();
    const clients = new Map<string, AIClient>();
    const clientFor = (profile: string = 'default') => {
        if (!clients.has(profile)) clients.set(profile, new AIClient(fake, { profile, recorder: usage }));
        return clients.get(profile)!;
    };
    const orchestrator = new Orchestrator({ name: 'test-run', runId: 'test-run', userId: 'user-1', clientFor, store, ...extra });
    return { orchestrator, store, usage, clientFor };
}

/** The same run again with the checkpoints saved so far (as the worker does after a pause or a crash). */
function goOn(fake: FakeProvider, store: MemoryRunStore, extra: Partial<OrchestratorOptions> = {}) {
    return orchestratorWith(fake, { steps: store.savedSteps(), ...extra }, store);
}

const writer: AgentDefinition = { name: 'writer', role: 'Write one sentence.', profile: 'fast' };

describe('code verifiers', () => {
    it('check length, words, plain text and JSON without any model', async () => {
        const ctx: any = {};
        expect(countWords('  one two  three ')).toBe(3);
        expect(await Verifiers.maxWords(2).check('one two three', ctx)).toEqual({ ok: false, problems: ['it has 3 words; the maximum is 2'] });
        expect(await Verifiers.minWords(2).check('one two', ctx)).toEqual({ ok: true, problems: [] });
        expect((await Verifiers.minWords(5).check('one', ctx)).problems[0]).toContain('minimum is 5');
        expect((await Verifiers.mustInclude(['Lima', 'Peru']).check('lima is nice', ctx)).problems).toEqual(['it must mention: Peru']);
        expect((await Verifiers.mustNotInclude(['As an AI']).check('As an AI, I think', ctx)).ok).toBe(false);
        expect((await Verifiers.plainText().check('# Title\ntext', ctx)).ok).toBe(false);
        expect((await Verifiers.plainText().check('- item', ctx)).ok).toBe(false);
        expect((await Verifiers.plainText().check('Just text, with 3.5 numbers.', ctx)).ok).toBe(true);
        expect((await Verifiers.notEmpty().check('   ', ctx)).ok).toBe(false);
        expect((await Verifiers.matchesSchema({ type: 'object', required: ['a'] }).check('{"a":1}', ctx)).ok).toBe(true);
        expect((await Verifiers.matchesSchema({ type: 'object', required: ['a'] }).check('{}', ctx)).problems).toEqual(['$.a: is required']);
        expect((await Verifiers.matchesSchema({ type: 'object' }).check('nope', ctx)).problems).toEqual(['it is not valid JSON']);
        expect((await codeVerifier('custom', text => text === 'ok' || 'not ok').check('no', ctx)).problems).toEqual(['not ok']);
    });

    it('the sample pipeline: verifiers, task and schema', async () => {
        expect(draftVerifiers(50, ['refund'], false).map(v => v.name)).toEqual(['not-empty', 'max-words-50', 'plain-text', 'must-not-include', 'must-include']);
        expect(draftVerifiers(50, [], true).map(v => v.kind)).toEqual(['code', 'code', 'code', 'code', 'llm']);
        expect(draftTask('TEXT', 40, ['a', 'b'])).toContain('at most 40 words.\nIt must mention: a, b.');
        // The fake provider can always answer the sample schema (the schema of the prompt ai.task_extractor)
        const taskSchema = (await prompts.get('ai.task_extractor').render()).outputSchema!;
        expect(validateJsonSchema(sampleFromSchema(taskSchema), taskSchema)).toEqual([]);
        expect(DRAFTER.profile).toBe('fast');
        // The instructions of the sample agents are prompts of the registry
        expect(DRAFTER.prompt).toEqual({ key: 'ai.sample.drafter' });
        expect((await prompts.get(REFINER.prompt!.key).render()).text).toContain('fix every listed problem');
    });
});

describe('agents and orchestration', () => {
    it('runs a plain agent, a structured agent and an agent with tools', async () => {
        const fake = new FakeProvider({ replies: ['Hello.', '{"approved":true,"problems":[]}', { toolCalls: [{ name: 'lookup', arguments: { q: 'x' } }] }, 'Found it.'] });
        const usage = new MemoryUsageRecorder();
        const context = { clientFor: (profile?: string) => new AIClient(fake, { profile: profile ?? 'default', recorder: usage }), call: { purpose: 'p', userId: 'u', runId: 'r' } };
        const plain = await runAgent(writer, 'Say hi', context);
        expect(plain).toEqual(expect.objectContaining({ agent: 'writer', status: 'completed', text: 'Hello.', value: 'Hello.', toolCalls: [], loop: null }));
        expect(fake.requests[0].system).toBe('Write one sentence.');
        const structured = await runAgent({ name: 'judge', role: 'Judge.', outputSchema: CRITIC_SCHEMA }, 'x', context);
        expect(structured.value).toEqual({ approved: true, problems: [] });
        const lookup: AITool = { definition: { name: 'lookup', description: 'd', parameters: { type: 'object' } }, execute: () => 'result' };
        const tooled = await runAgent({ name: 'researcher', role: 'Research.', tools: [lookup] }, 'x', context);
        expect(tooled.text).toBe('Found it.');
        expect(tooled.toolCalls.map(record => record.status)).toEqual(['ok']);
        // Every call is accounted with the purpose of its agent and the run id
        expect(usage.entries.map(e => e.purpose)).toEqual(['agent:writer', 'agent:judge', 'agent:researcher', 'agent:researcher']);
        expect(usage.entries.every(e => e.runId === 'r')).toBe(true);
    });

    it('pipeline: each agent receives the previous output (or what the step builds); every step is a checkpoint', async () => {
        const fake = new FakeProvider({ handler: (request) => `<${request.system}:${request.messages[0].content}>` });
        const { orchestrator, store } = orchestratorWith(fake);
        const outputs = await orchestrator.pipeline([
            { agent: { name: 'a', role: 'A' } },
            { agent: { name: 'b', role: 'B' } },
            { agent: { name: 'c', role: 'C' }, input: (previous, original) => `${original}+${previous!.text.length}` },
        ], 'start');
        expect(outputs.map(o => o.text)).toEqual(['<A:start>', '<B:<A:start>>', '<C:start+13>']);
        expect(store.savedSteps().map(s => `${s.index}:${s.agent}:${s.kind}:${s.status}`)).toEqual(['0:a:agent:ok', '1:b:agent:ok', '2:c:agent:ok']);
        expect(store.savedSteps()[1].input).toBe('<A:start>');
        const totals = orchestrator.totals();
        expect(totals.steps).toBe(3);
        expect(totals.usage.totalTokens).toBeGreaterThan(0);
        expect(store.totals.get('test-run')).toEqual(expect.objectContaining({ steps: 3, inputTokens: totals.inputTokens }));
        expect(lastAgentText(orchestrator.steps())).toBe('<C:start+13>');
    });

    it('a run that goes on gives the saved steps without calling the model again', async () => {
        const fake = new FakeProvider({ handler: (request) => `<${request.system}>` });
        const first = orchestratorWith(fake);
        await first.orchestrator.runAgent({ name: 'a', role: 'A' }, 'x');
        expect(fake.requests).toHaveLength(1);

        const again = goOn(fake, first.store);
        const outputs = await again.orchestrator.pipeline([{ agent: { name: 'a', role: 'A' } }, { agent: { name: 'b', role: 'B' } }], 'x');
        expect(outputs.map(o => o.text)).toEqual(['<A>', '<B>']);
        // Only b called the model
        expect(fake.requests.map(r => r.system)).toEqual(['A', 'B']);
        // The code of the orchestration changed: the run cannot go on
        const changed = goOn(fake, first.store);
        await expect(changed.orchestrator.runAgent({ name: 'other', role: 'O' }, 'x')).rejects.toThrow(RunReplayError);
        await expect(goOn(fake, first.store).orchestrator.review('t', [Verifiers.notEmpty()], 1)).rejects.toThrow('the orchestration now asks for "verifier not-empty"');
    });

    it('router: a rule of code first, the LLM classifier only when the rule cannot decide, then the fallback (and its decision is a checkpoint)', async () => {
        const routes = { billing: { name: 'billing-agent', role: 'Billing' }, tech: { name: 'tech-agent', role: 'Tech' } };
        const rule = (input: string) => (/invoice|refund/i.test(input) ? 'billing' : null);

        const byRule = orchestratorWith(new FakeProvider({ replies: ['billing answer'] }));
        expect((await byRule.orchestrator.route('My invoice is wrong', routes, { rule, fallback: 'tech' })).route).toBe('billing');
        expect(byRule.orchestrator.steps()[0].summary).toBe('→ billing (rule)');

        const fake = new FakeProvider({ replies: ['{"route":"tech"}', 'tech answer'] });
        const byLlm = orchestratorWith(fake);
        const routed = await byLlm.orchestrator.route('The app crashes', routes, { rule, fallback: 'billing', classifier: { descriptions: { billing: 'money', tech: 'bugs' } } });
        expect(routed).toEqual({ route: 'tech', output: expect.objectContaining({ text: 'tech answer' }) });
        expect(fake.requests[0].system).toContain('- tech: bugs');
        expect(fake.requests[0].responseFormat?.schema).toEqual(expect.objectContaining({ properties: { route: { type: 'string', enum: ['billing', 'tech'] } } }));
        expect(byLlm.orchestrator.steps()[0]).toEqual(expect.objectContaining({ agent: 'router', kind: 'router', summary: '→ tech (llm)' }));
        // Going on: the saved decision, no classifier call
        const replay = goOn(fake, byLlm.store);
        expect((await replay.orchestrator.route('The app crashes', routes, { rule, fallback: 'billing', classifier: { descriptions: {} } })).route).toBe('tech');
        expect(fake.requests).toHaveLength(2);
        // A saved route the code no longer has
        await expect(goOn(fake, byLlm.store).orchestrator.route('x', { billing: routes.billing }, { fallback: 'billing' })).rejects.toThrow(RunReplayError);

        const byFallback = orchestratorWith(new FakeProvider({ replies: ['fallback answer'] }));
        expect((await byFallback.orchestrator.route('hello', routes, { rule, fallback: 'tech' })).route).toBe('tech');
    });

    it('writer ⇄ reviewer: the code finds the problems, the reviser fixes them, the critic runs only after the code passes', async () => {
        const fake = new FakeProvider({ replies: [
            'This draft is far too long for the limit we set here today.',   // round 1: too long, missing "refund"
            'Refund within 30 days.',                                         // round 2: passes the code
            '{"approved":false,"problems":["it does not say where the money goes"]}',
            'Refund within 30 days to your card.',                            // round 3: passes all
            '{"approved":true,"problems":[]}',
        ] });
        const { orchestrator } = orchestratorWith(fake);
        const result = await orchestrator.reviseUntilApproved({
            writer, reviser: { name: 'reviser', role: 'Fix it.' }, input: 'Explain refunds',
            verifiers: [llmCritic('- It is complete.'), Verifiers.maxWords(8), Verifiers.mustInclude(['refund'])], maxRounds: 3,
        });
        expect(result).toEqual({ approved: true, output: 'Refund within 30 days to your card.', rounds: 3, problems: [] });

        const steps = orchestrator.steps().map(s => `${s.round}:${s.agent}:${s.status}`);
        expect(steps).toEqual([
            '1:writer:ok', '1:max-words-8:rejected', '1:must-include:rejected',
            '2:reviser:ok', '2:max-words-8:ok', '2:must-include:ok', '2:critic:rejected',
            '3:reviser:ok', '3:max-words-8:ok', '3:must-include:ok', '3:critic:ok',
        ]);
        // The reviser got the task, its draft and the concrete problems of the code
        expect(fake.requests[1].messages[0].content).toBe(defaultReviseInput('Explain refunds', 'This draft is far too long for the limit we set here today.',
            ['it has 13 words; the maximum is 8', 'it must mention: refund']));
        expect(orchestrator.steps().find(s => s.kind === 'critic')?.usage.totalTokens).toBeGreaterThan(0);
    });

    it('at maxRounds: "stop" reports the remaining problems; by default the run pauses (limit) and goes on with as many rounds again', async () => {
        const stop = orchestratorWith(new FakeProvider({ handler: () => 'way too many words in this answer' }));
        const result = await stop.orchestrator.reviseUntilApproved({ writer, input: 'x', verifiers: [Verifiers.maxWords(2)], maxRounds: 2, onLimit: 'stop' });
        expect(result).toEqual({ approved: false, output: 'way too many words in this answer', rounds: 2, problems: ['it has 7 words; the maximum is 2'] });
        expect(stop.orchestrator.steps().filter(s => s.kind === 'agent')).toHaveLength(2);

        let calls = 0;
        const fake = new FakeProvider({ handler: () => (++calls >= 3 ? 'two words' : 'way too many words in this answer') });
        const paused = orchestratorWith(fake);
        const pause = await paused.orchestrator.reviseUntilApproved({ writer, input: 'x', verifiers: [Verifiers.maxWords(2)], maxRounds: 2 }).catch(e => e);
        expect(pause).toBeInstanceOf(RunPausedError);
        expect(pause.reason).toBe('limit');
        expect(pause.detail).toEqual(expect.objectContaining({ step: 4, limit: 'rounds', rounds: 2, problems: ['it has 7 words; the maximum is 2'] }));
        expect(paused.store.savedSteps()[4]).toEqual(expect.objectContaining({ kind: 'limit', status: 'paused' }));
        // Closing it keeps the last draft
        expect(lastAgentText(paused.store.savedSteps())).toBe('way too many words in this answer');

        // Without a decision for that step the run pauses again there
        const undecided = await goOn(fake, paused.store).orchestrator.reviseUntilApproved({ writer, input: 'x', verifiers: [Verifiers.maxWords(2)], maxRounds: 2 }).catch(e => e);
        expect(undecided).toBeInstanceOf(RunPausedError);
        expect(fake.requests).toHaveLength(2);

        const goesOn = goOn(fake, paused.store, { resume: { step: 4, decision: 'continue' } });
        const approved = await goesOn.orchestrator.reviseUntilApproved({ writer, input: 'x', verifiers: [Verifiers.maxWords(2)], maxRounds: 2 });
        expect(approved).toEqual({ approved: true, output: 'two words', rounds: 3, problems: [] });
        expect(fake.requests).toHaveLength(3);
        expect(goesOn.store.savedSteps()[4]).toEqual(expect.objectContaining({ kind: 'limit', status: 'ok', summary: 'continued' }));
    });

    it('askUser pauses with the question (reason "user") and goes on with the answer', async () => {
        const fake = new FakeProvider({ handler: (request) => `answer for ${request.messages[0].content}` });
        const flow = async (orchestrator: Orchestrator) => {
            const customer = await orchestrator.askUser('Which customer?');
            return (await orchestrator.runAgent(writer, customer)).text;
        };
        const first = orchestratorWith(fake);
        const pause = await flow(first.orchestrator).catch(e => e);
        expect(pause).toEqual(expect.objectContaining({ reason: 'user', detail: { step: 0, question: 'Which customer?' } }));
        expect(fake.requests).toHaveLength(0);
        const answered = goOn(fake, first.store, { resume: { step: 0, decision: 'answer', answer: 'ACME' } });
        expect(await flow(answered.orchestrator)).toBe('answer for ACME');
        // Saved: a second turn gives the answer without asking again
        expect(await flow(goOn(fake, answered.store).orchestrator)).toBe('answer for ACME');
        expect(fake.requests).toHaveLength(1);
        // The decision of another step does not answer this one
        expect(await flow(orchestratorWith(fake, { resume: { step: 9, decision: 'answer', answer: 'x' } }).orchestrator).catch(e => e.reason)).toBe('user');
    });

    it('pauses the run before a tool with side effects (approval) and goes on with the decision, running the tool once with its idempotency key', async () => {
        const execute = jest.fn(async (_args: any, context: any) => ({ refunded: true, key: context.idempotencyKey }));
        const refundTool: AITool = { definition: { name: 'issue_refund', description: 'Pays money back', parameters: { type: 'object' } }, sideEffects: true, execute };
        const fake = new FakeProvider({ replies: [{ toolCalls: [{ id: 'call-1', name: 'issue_refund', arguments: { amount: 5 } }] }, 'Refund sent.', 'Summary.'] });
        const agent = { name: 'agent', role: 'r', tools: [refundTool] };
        const flow = (orchestrator: Orchestrator) => orchestrator.pipeline([{ agent }, { agent: writer }], 'refund me');

        const first = orchestratorWith(fake);
        const pause = await flow(first.orchestrator).catch(e => e);
        expect(pause).toEqual(expect.objectContaining({ reason: 'approval', detail: { step: 0, agent: 'agent', tool: 'issue_refund', arguments: { amount: 5 } } }));
        expect(execute).not.toHaveBeenCalled();
        expect(first.store.savedSteps()[0]).toEqual(expect.objectContaining({ status: 'awaiting_approval', summary: 'waiting for approval of the tool issue_refund' }));

        // The run goes on for another reason: it still waits there
        expect((await flow(goOn(fake, first.store).orchestrator).catch(e => e)).reason).toBe('approval');

        const approved = goOn(fake, first.store, { resume: { step: 0, decision: 'approved' } });
        const outputs = await flow(approved.orchestrator);
        expect(outputs.map(o => o.text)).toEqual(['Refund sent.', 'Summary.']);
        expect(execute).toHaveBeenCalledTimes(1);
        expect(execute.mock.calls[0][1].idempotencyKey).toBe('test-run:0:call-1');
        expect(approved.store.savedSteps()[0].toolCalls).toEqual([expect.objectContaining({ status: 'ok' })]);
        // Going on again: nothing runs twice
        await flow(goOn(fake, approved.store).orchestrator);
        expect(execute).toHaveBeenCalledTimes(1);

        // Rejected: the model is told and goes on without the tool
        const refusing = new FakeProvider({ replies: [{ toolCalls: [{ name: 'issue_refund' }] }, 'I cannot refund.'] });
        const second = orchestratorWith(refusing);
        await second.orchestrator.runAgent(agent, 'x').catch(() => null);
        const rejected = goOn(refusing, second.store, { resume: { step: 0, decision: 'rejected' } });
        expect((await rejected.orchestrator.runAgent(agent, 'x')).toolCalls[0].status).toBe('rejected');
        expect(refusing.requests[1].messages[refusing.requests[1].messages.length - 1].content).toContain('did not approve');
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('a person asks to change the action that waits: nothing runs, the agent proposes it again with the change and waits again', async () => {
        const execute = jest.fn(() => ({ ok: true }));
        const invite: AITool = { definition: { name: 'invite', description: 'd', parameters: { type: 'object' } }, sideEffects: true, execute };
        const agent: AgentDefinition = { name: 'agent', role: 'r', tools: [invite] };
        const fake = new FakeProvider({ replies: [
            { toolCalls: [{ name: 'invite', arguments: { email: 'ana@example.com', role: 'member' } }] },
            { toolCalls: [{ name: 'invite', arguments: { email: 'ana@example.com', role: 'admin' } }] }, 'Ana is invited as admin.',
        ] });
        const first = orchestratorWith(fake);
        await first.orchestrator.runAgent(agent, 'invite ana').catch(() => null);
        const changed = goOn(fake, first.store, { resume: { step: 0, decision: 'changes', answer: 'as admin' } });
        const again = await changed.orchestrator.runAgent(agent, 'invite ana').catch(e => e);
        expect(again).toEqual(expect.objectContaining({ reason: 'approval', detail: expect.objectContaining({ arguments: { email: 'ana@example.com', role: 'admin' } }) }));
        expect(execute).not.toHaveBeenCalled();
        const told = fake.requests[1].messages[fake.requests[1].messages.length - 1].content;
        expect(told).toContain('"as admin"');
        expect(told).toContain('Call invite again');

        const approved = await goOn(fake, changed.store, { resume: { step: 0, decision: 'approved' } }).orchestrator.runAgent(agent, 'invite ana');
        expect(approved.text).toBe('Ana is invited as admin.');
        expect(approved.toolCalls.map(call => call.status)).toEqual(['changes', 'ok']);
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('a person asks for a change and the model answers as if it was done: it is asked for the values only, and without them the answer is marked', async () => {
        const execute = jest.fn(() => ({ ok: true }));
        const parameters = { type: 'object' as const, properties: { email: { type: 'string' as const }, role: { type: 'string' as const } }, required: ['email'], additionalProperties: false };
        const invite: AITool = { definition: { name: 'invite', description: 'd', parameters }, sideEffects: true, execute };
        const agent: AgentDefinition = { name: 'agent', role: 'r', tools: [invite] };
        const asks = { toolCalls: [{ name: 'invite', arguments: { email: 'ana@example.com' } }] };
        const says = 'Invito a otra@example.com como miembro.';
        const change = { resume: { step: 0, decision: 'changes' as const, answer: 'otra@example.com' } };

        // The values come with the change: the action waits again, and the answer nobody can trust is not shown
        const listens = new FakeProvider({ replies: [asks, says, JSON.stringify({ possible: true, arguments: { email: 'otra@example.com', role: null } }), 'Done.'] });
        const first = orchestratorWith(listens);
        await first.orchestrator.runAgent(agent, 'invite ana').catch(() => null);
        const changed = goOn(listens, first.store, change);
        const again = await changed.orchestrator.runAgent(agent, 'invite ana').catch(e => e);
        expect(again).toEqual(expect.objectContaining({ reason: 'approval', detail: expect.objectContaining({ arguments: { email: 'otra@example.com' } }) }));
        expect(listens.requests[2]).toEqual(expect.objectContaining({ responseFormat: expect.objectContaining({ type: 'json' }) }));
        expect(listens.requests[2].messages).toHaveLength(1);
        expect(listens.requests[2].messages[0].content).toContain('The change they want: otra@example.com');
        expect(execute).not.toHaveBeenCalled();
        const approved = await goOn(listens, changed.store, { resume: { step: 0, decision: 'approved' } }).orchestrator.runAgent(agent, 'invite ana');
        expect(approved).toEqual(expect.objectContaining({ text: 'Done.' }));
        expect(approved.unconfirmed).toBeUndefined();
        expect(execute).toHaveBeenCalledWith({ email: 'otra@example.com' }, expect.anything());

        // A call the tool cannot read is not a proposal: the values are asked for too
        const unread = { toolCalls: [{ name: 'invite', arguments: { email: 'otra@example.com', q: 'otra' } }] };
        const strays = new FakeProvider({ replies: [asks, unread, says, JSON.stringify({ possible: true, arguments: { email: 'otra@example.com' } })] });
        const third = orchestratorWith(strays);
        await third.orchestrator.runAgent(agent, 'invite ana').catch(() => null);
        expect(await goOn(strays, third.store, change).orchestrator.runAgent(agent, 'invite ana').catch(e => e))
            .toEqual(expect.objectContaining({ reason: 'approval', detail: expect.objectContaining({ arguments: { email: 'otra@example.com' } }) }));

        // No values, the same ones or values that do not fit: the answer stays, marked, and it is asked only once
        execute.mockClear();
        for (const values of ['I invite her.', { possible: false, arguments: { email: 'otra@example.com' } }, { possible: true, arguments: { email: 'ana@example.com' } },
            { possible: true, arguments: { role: 'admin' } }]) {
            const insists = new FakeProvider({ replies: [asks, says, typeof values === 'string' ? values : JSON.stringify(values), 'never asked'] });
            const other = orchestratorWith(insists);
            await other.orchestrator.runAgent(agent, 'invite ana').catch(() => null);
            const end = goOn(insists, other.store, change);
            expect(await end.orchestrator.runAgent(agent, 'invite ana')).toEqual(expect.objectContaining({ text: says, unconfirmed: true }));
            expect(insists.requests).toHaveLength(3);
            expect(answerOf(end.orchestrator.steps())).toEqual(expect.objectContaining({ unconfirmed: true }));
        }
        expect(execute).not.toHaveBeenCalled();
    });

    it('a tool loop at its limit of model calls pauses (limit) and goes on with as many calls again', async () => {
        const lookup: AITool = { definition: { name: 'lookup', description: 'd', parameters: { type: 'object' } }, execute: jest.fn(() => 'r') };
        let calls = 0;
        const fake = new FakeProvider({ handler: () => (++calls <= 3 ? { toolCalls: [{ name: 'lookup' }] } : 'done') });
        const agent: AgentDefinition = { name: 'searcher', role: 'r', tools: [lookup], maxToolSteps: 2 };
        const first = orchestratorWith(fake);
        const pause = await first.orchestrator.runAgent(agent, 'x').catch(e => e);
        expect(pause).toEqual(expect.objectContaining({ reason: 'limit', detail: expect.objectContaining({ limit: 'tool_steps', max: 2 }) }));
        expect(first.store.savedSteps()[0].status).toBe('paused');
        const output = await goOn(fake, first.store, { resume: { step: 0, decision: 'continue' } }).orchestrator.runAgent(agent, 'x');
        expect(output.text).toBe('done');
        // 2 calls, then 2 more after the person said "continue"; the tools of the first ones did not run again
        expect(fake.requests).toHaveLength(4);
        expect(lookup.execute).toHaveBeenCalledTimes(3);
    });

    it('a crash in the middle of a tool loop goes on from the last tool that ran (nothing is done twice)', async () => {
        const execute = jest.fn(() => 'done');
        const write: AITool = { definition: { name: 'write_row', description: 'd', parameters: { type: 'object' } }, sideEffects: false, execute };
        const fake = new FakeProvider({ replies: [{ toolCalls: [{ id: 'w1', name: 'write_row' }, { id: 'w2', name: 'write_row' }] }, 'Both rows written.'] });
        const store = new MemoryRunStore('test-run');
        const saved: RunStep[] = [];
        let dead = false;
        // The worker dies right after the checkpoint of the first tool: it never writes again
        const crashing = { save: async (step: RunStep, totals: any) => {
            if (dead) throw new Error('the process died');
            saved.push(step);
            const answer = await store.save(step, totals);
            if (saved.length === 2) {
                dead = true;
                throw new Error('the process died');
            }
            return answer;
        } };
        const agent = { name: 'writer', role: 'r', tools: [write] };
        await expect(orchestratorWith(fake, { store: crashing }).orchestrator.runAgent(agent, 'x')).rejects.toThrow('the process died');
        expect(execute).toHaveBeenCalledTimes(1);
        expect(store.savedSteps()[0].status).toBe('running');

        const output = await goOn(fake, store).orchestrator.runAgent(agent, 'x');
        expect(output.text).toBe('Both rows written.');
        // w1 was saved before the crash: only w2 ran, and the model was not asked again for the tools
        expect(execute).toHaveBeenCalledTimes(2);
        expect(fake.requests).toHaveLength(2);
        expect(output.toolCalls.map(record => record.call.id)).toEqual(['w1', 'w2']);
    });

    it('records a failing agent (message only, masked) and runs it again when the run goes on', async () => {
        const fake = new FakeProvider({ replies: [{ error: new AIError('unavailable', 'provider down token=abc') }, 'It works now.'] });
        const { orchestrator, store } = orchestratorWith(fake);
        await expect(orchestrator.runAgent(writer, 'x')).rejects.toThrow('provider down');
        expect(store.savedSteps()[0]).toEqual(expect.objectContaining({ status: 'failed', summary: 'provider down token=***' }));
        expect((await goOn(fake, store).orchestrator.runAgent(writer, 'x')).text).toBe('It works now.');
        // A verifier that throws is recorded the same way
        const broken = codeVerifier('broken', () => { throw new Error('bug in the verifier'); });
        const verifying = orchestratorWith(new FakeProvider());
        await expect(verifying.orchestrator.review('t', [broken], 1)).rejects.toThrow('bug in the verifier');
        expect(verifying.store.savedSteps()[0]).toEqual(expect.objectContaining({ kind: 'verifier', status: 'failed' }));
    });

    it('a cancel stops the run at its next step; a lost lease and no credits leave the checkpoints as they are', async () => {
        const fake = new FakeProvider({ handler: () => 'text' });
        const canceled = orchestratorWith(fake);
        await canceled.orchestrator.runAgent(writer, 'one');
        canceled.store.cancelRequested = true;
        await canceled.orchestrator.runAgent(writer, 'two');
        await expect(canceled.orchestrator.runAgent(writer, 'three')).rejects.toThrow(RunStoppedError);
        await expect(canceled.orchestrator.review('t', [Verifiers.notEmpty()], 1)).rejects.toThrow(RunStoppedError);
        expect(canceled.store.savedSteps()).toHaveLength(2);

        const lost = orchestratorWith(fake);
        lost.store.leaseLost = true;
        await expect(lost.orchestrator.runAgent(writer, 'x')).rejects.toThrow(RunLeaseLostError);

        const broke = orchestratorWith(new FakeProvider({ replies: [{ error: new AICreditsError('no credits') }] }));
        await expect(broke.orchestrator.runAgent(writer, 'x')).rejects.toThrow('no credits');
        await expect(orchestratorWith(new FakeProvider({ replies: [{ error: new AICreditsError('no credits') }] })).orchestrator
            .review('t', [llmCritic('- ok')], 1)).rejects.toThrow('no credits');
        // Nothing saved: the step runs when the run goes on
        expect(broke.store.savedSteps()).toEqual([]);
    });

    it('summaries are one line, masked and short; the memory store keeps copies', async () => {
        expect(summarize('a\n\n b   c')).toBe('a b c');
        expect(summarize('x'.repeat(400), 10)).toBe('xxxxxxxxxx…');
        expect(summarize('Bearer abcdef123')).toBe('Bearer ***');
        expect(lastAgentText([])).toBe('');
        const { orchestrator } = orchestratorWith(new FakeProvider());
        expect(orchestrator.id).toBe('test-run');
        expect(new Orchestrator({ name: 'n' }).id).toMatch(/^[0-9a-f-]{36}$/);
        expect(new MemoryRunStore().savedSteps()).toEqual([]);
        expect(ConfigManager.getInstance().getConfig().AI.AGENTS.MAX_ROUNDS).toBeGreaterThan(0);
    });
});
