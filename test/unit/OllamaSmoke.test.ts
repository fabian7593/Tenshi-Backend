import { AIClient } from '@TenshiJS/ai/AIClient';
import { MemoryUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { OllamaProvider } from '@TenshiJS/ai/providers/OllamaProvider';
import { Orchestrator } from '@TenshiJS/ai/agents/Orchestrator';
import { MemoryRunStore } from '@TenshiJS/ai/agents/RunStore';
import { AITool } from '@TenshiJS/ai/tools/ToolLoop';
import { DRAFTER, REFINER, draftTask, draftVerifiers } from '@TenshiJS/builtin/ai/agents/DraftVerifyRefine';
import { prompts } from '@TenshiJS/ai/prompts/PromptRegistry';

/*
    Smoke test against a LOCAL Ollama (no cost, no key). Opt-in: it only runs with
        TENSHI_AI_OLLAMA_TESTS=1
    and optionally TENSHI_OLLAMA_TEST_URL (default http://127.0.0.1:11434) and
    TENSHI_OLLAMA_TEST_MODEL (default qwen2.5:7b-instruct). Embeddings are tested only when a model
    with the "embedding" capability is installed (nothing is pulled).
    The answers of a real model vary: the assertions check the shape and the code-verified parts.
*/

const enabled = process.env.TENSHI_AI_OLLAMA_TESTS === '1';
const baseUrl = process.env.TENSHI_OLLAMA_TEST_URL || 'http://127.0.0.1:11434';
const model = process.env.TENSHI_OLLAMA_TEST_MODEL || 'qwen2.5:7b-instruct';
const SLOW = 240_000;

function ollama(embeddingModel: string = ''): OllamaProvider {
    return new OllamaProvider({
        name: 'ollama', baseUrl, apiKey: '', model, embeddingModel, temperature: 0, maxTokens: 256,
        timeoutMs: 180_000, maxRetries: 1, retryBaseDelayMs: 500, maxConcurrency: 1,
    });
}

(enabled ? describe : describe.skip)('Ollama smoke test (opt-in: TENSHI_AI_OLLAMA_TESTS=1)', () => {
    const usage = new MemoryUsageRecorder();
    const client = new AIClient(ollama(), { profile: 'ollama-smoke', recorder: usage });
    const context = { purpose: 'smoke', userId: null };

    it('has the chat model installed', async () => {
        const models = await ollama().listModels();
        expect(models.map(m => m.name)).toContain(model);
    }, SLOW);

    it('chats (normalized result with tokens and latency)', async () => {
        const result = await client.chat({ messages: [{ role: 'user', content: 'Reply with the single word: pong' }], maxTokens: 16 }, context);
        expect(result.provider).toBe('ollama');
        expect(result.text.toLowerCase()).toContain('pong');
        expect(result.usage.inputTokens).toBeGreaterThan(0);
        expect(result.latencyMs).toBeGreaterThan(0);
        expect(usage.entries[usage.entries.length - 1]).toEqual(expect.objectContaining({ status: 'ok', provider: 'ollama' }));
    }, SLOW);

    it('streams', async () => {
        const pieces: string[] = [];
        const result = await client.chatStream({ messages: [{ role: 'user', content: 'Count from 1 to 5, separated by spaces.' }], maxTokens: 32 }, context, p => pieces.push(p));
        expect(pieces.length).toBeGreaterThan(1);
        expect(pieces.join('')).toBe(result.text);
    }, SLOW);

    it('returns structured output validated against the schema', async () => {
        // The instructions and the schema are the prompt ai.task_extractor of the registry
        const task = await prompts.get('ai.task_extractor').render();
        const structured = await client.structured(task.toRequest('Urgent: pay the electricity bill before 2026-12-05. Tags: home, bills.'),
            task.outputSchema!, context);
        console.log(`structured output after ${structured.attempts} attempt(s): ${JSON.stringify(structured.value)}`);
        expect((structured.value as any).priority).toMatch(/^(low|medium|high)$/);
    }, SLOW);

    it('calls a tool in the bounded loop', async () => {
        const add: AITool<{ a: number; b: number }> = {
            definition: { name: 'add', description: 'Adds two numbers and returns the sum',
                          parameters: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } },
            execute: ({ a, b }) => ({ sum: a + b }),
        };
        const result = await client.runTools({ system: 'Use the add tool for every addition.', messages: [{ role: 'user', content: 'What is 1234 + 4321? Use the tool.' }] },
                                              [add], context, { maxSteps: 4 });
        console.log(`tool loop: ${result.status}, ${result.modelCalls} model call(s), tools: ${result.toolCalls.map(c => c.status).join(',')}`);
        expect(result.toolCalls.some(call => call.call.name === 'add' && call.status === 'ok')).toBe(true);
        expect(result.text.replace(/[,.\s]/g, '')).toContain('5555');
    }, SLOW);

    it('runs the sample draft → verify → refine pipeline (the code decides, not the model)', async () => {
        const orchestrator = new Orchestrator({ name: 'smoke-draft-verify-refine', store: new MemoryRunStore(), clientFor: () => client });
        const text = 'Our store accepts refunds within 30 days of the purchase. The money goes back to the original card ' +
                     'in five business days. Products must be unused and in their box. Gift cards cannot be refunded.';
        const review = await orchestrator.reviseUntilApproved({ writer: DRAFTER, reviser: REFINER, input: draftTask(text, 30, ['refund', '30 days']),
                                                                verifiers: draftVerifiers(30, ['refund', '30 days'], false), maxRounds: 3, onLimit: 'stop' });
        const steps = orchestrator.steps();
        console.log(`pipeline: approved=${review.approved} rounds=${review.rounds} steps=${steps.length} tokens=${orchestrator.totals().usage.totalTokens}`);
        expect(steps.filter(step => step.kind === 'agent').length).toBe(review.rounds);
        if (review.approved) {
            expect(draftVerifiers(30, ['refund', '30 days'], false).every(v => v.kind === 'code')).toBe(true);
        }
    }, SLOW * 2);

    it('embeds when an embedding model is installed (nothing is pulled)', async () => {
        const installed = (await ollama().listModels()).find(m => m.capabilities.includes('embedding'));
        if (!installed) {
            console.warn('skipped: no Ollama model with the "embedding" capability is installed');
            return;
        }
        const result = await new AIClient(ollama(installed.name), { profile: 'x' }).embed(['hello world', 'hola mundo'], context);
        expect(result.vectors).toHaveLength(2);
        expect(result.vectors[0].length).toBeGreaterThan(10);
    }, SLOW);
});
