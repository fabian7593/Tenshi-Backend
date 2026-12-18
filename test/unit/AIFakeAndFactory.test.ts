import ConfigManager, { applyEnvOverrides, normalizeAIConfig, normalizeConfig } from '@TenshiJS/config/ConfigManager';
import { findProductionConfigProblems } from '@TenshiJS/config/StartupGuard';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { profileProblems, resolveAIProfile, supportedProviders } from '@TenshiJS/ai/AIConfig';
import { aiConfigurationWarnings, getAIClient, resetAI } from '@TenshiJS/ai/AI';
import { AIError } from '@TenshiJS/ai/AIErrors';
import { FakeProvider, hashingEmbedding, sampleFromSchema, estimateTokens } from '@TenshiJS/ai/providers/FakeProvider';
import { FallbackProvider } from '@TenshiJS/ai/providers/FallbackProvider';
import { OllamaProvider } from '@TenshiJS/ai/providers/OllamaProvider';
import { OpenAICompatibleProvider } from '@TenshiJS/ai/providers/OpenAICompatibleProvider';
import { AnthropicProvider } from '@TenshiJS/ai/providers/AnthropicProvider';
import { GeminiProvider } from '@TenshiJS/ai/providers/GeminiProvider';
import { cosineSimilarity } from '@TenshiJS/ai/rag/Retrieval';

const ai = ConfigManager.getInstance().getConfig().AI;
const original = JSON.parse(JSON.stringify(ai));

afterEach(() => {
    Object.assign(ai, JSON.parse(JSON.stringify(original)));
    resetAI();
});

describe('fake provider (deterministic, scriptable, offline)', () => {
    it('answers a fixed text without a script, and the simplest valid JSON for a schema', async () => {
        const fake = new FakeProvider();
        const first = await fake.chat({ messages: [{ role: 'user', content: 'What   is RAG?' }] });
        const again = await fake.chat({ messages: [{ role: 'user', content: 'What   is RAG?' }] });
        expect(first.text).toBe('Fake answer about: What is RAG?');
        expect(again.text).toBe(first.text);
        // It never invents citations by echoing the numbered sources of a grounded prompt
        expect((await fake.chat({ messages: [{ role: 'user', content: 'Sources: [1] a [2] b' }] })).text).toBe('Fake answer about: Sources: a b');
        expect(first).toEqual(expect.objectContaining({ provider: 'fake', model: 'fake-chat', finishReason: 'stop', latencyMs: 0 }));
        expect(first.usage.inputTokens).toBe(estimateTokens('\nWhat   is RAG?'));

        const json = await fake.chat({ messages: [{ role: 'user', content: 'x' }], responseFormat: { type: 'json', schema: {
            type: 'object', properties: { a: { type: 'string', enum: ['x', 'y'] }, n: { type: 'integer', minimum: 2 }, list: { type: 'array', items: { type: 'string' }, minItems: 1 },
                                          maybe: { type: ['string', 'null'], pattern: '^\\d+$' }, ok: { type: 'boolean' }, short: { type: 'string', maxLength: 2 }, padded: { type: 'string', minLength: 6 } } } } });
        expect(JSON.parse(json.text)).toEqual({ a: 'x', n: 2, list: ['fake'], maybe: null, ok: false, short: 'fa', padded: 'fakexx' });
        expect(JSON.parse((await fake.chat({ messages: [], responseFormat: { type: 'json' } })).text)).toEqual({});
        expect(fake.requests).toHaveLength(5);
    });

    it('follows a script: texts, tool calls, errors, then a handler', async () => {
        const fake = new FakeProvider({ replies: ['one', { toolCalls: [{ name: 'weather', arguments: { city: 'Lima' } }] }] })
            .reply({ error: new AIError('timeout', 'slow') })
            .setHandler((request, call) => ({ text: `call ${call}: ${request.messages.length}`, usage: { inputTokens: 1, outputTokens: 1 } }));
        expect((await fake.chat({ messages: [] })).text).toBe('one');
        const tools = await fake.chat({ messages: [] });
        expect(tools.finishReason).toBe('tool_calls');
        expect(tools.toolCalls[0]).toEqual(expect.objectContaining({ name: 'weather', arguments: { city: 'Lima' } }));
        await expect(fake.chat({ messages: [] })).rejects.toMatchObject({ code: 'timeout' });
        const handled = await fake.chat({ messages: [{ role: 'user', content: 'a' }] });
        expect(handled.text).toBe('call 4: 1');
        expect(handled.usage).toEqual({ inputTokens: 1, outputTokens: 1, totalTokens: 2 });

        const pieces: string[] = [];
        const streamed = await new FakeProvider({ replies: ['Hello there world'] }).chatStream({ messages: [] }, piece => pieces.push(piece));
        expect(pieces).toEqual(['Hello ', 'there ', 'world']);
        expect(streamed.text).toBe('Hello there world');
    });

    it('makes deterministic hashing embeddings: shared words are near', async () => {
        const fake = new FakeProvider({ dimensions: 64 });
        const result = await fake.embed({ input: ['invoices are paid monthly', 'monthly invoices paid', 'the cat sleeps', ''] });
        expect(result.vectors).toHaveLength(4);
        expect(result.vectors[0]).toHaveLength(64);
        expect(result.vectors[0]).toEqual(hashingEmbedding('invoices are paid monthly', 64));
        expect(cosineSimilarity(result.vectors[0], result.vectors[1])).toBeGreaterThan(cosineSimilarity(result.vectors[0], result.vectors[2]));
        // Never a zero vector
        expect(result.vectors[3][0]).toBe(1);
        expect(Math.hypot(...result.vectors[0])).toBeCloseTo(1, 6);
        expect(sampleFromSchema({ default: 5 })).toBe(5);
        expect(sampleFromSchema({ examples: ['e'] })).toBe('e');
        expect(sampleFromSchema({ const: 'c' })).toBe('c');
        expect(sampleFromSchema({ type: 'null' })).toBeNull();
    });
});

describe('AI provider factory and profiles', () => {
    it('resolves the default profile and named profiles (they inherit AI.PROVIDER and the models)', () => {
        Object.assign(ai, normalizeAIConfig({
            PROVIDER: 'ollama', MODEL: 'qwen2.5:7b-instruct', EMBEDDING_MODEL: 'nomic-embed-text', TEMPERATURE: 0.4, MAX_TOKENS: 300,
            PROFILES: { fast: { TEMPERATURE: 0 }, smart: { PROVIDER: 'openai', MODEL: 'model-x' }, embeddings: { PROVIDER: 'fake' } },
            PROVIDERS: { OPENAI: { API_KEY: 'test-key-not-real' }, ollama: { BASE_URL: 'http://gpu-box:11434' } },
        }));
        expect(resolveAIProfile(ai)).toEqual(expect.objectContaining({ name: 'default', provider: 'ollama', model: 'qwen2.5:7b-instruct',
            embeddingModel: 'nomic-embed-text', temperature: 0.4, maxTokens: 300, baseUrl: 'http://gpu-box:11434', apiKey: '', configured: true }));
        expect(resolveAIProfile(ai, 'fast')).toEqual(expect.objectContaining({ provider: 'ollama', model: 'qwen2.5:7b-instruct', temperature: 0 }));
        // Its own provider: no models of another provider are inherited
        expect(resolveAIProfile(ai, 'smart')).toEqual(expect.objectContaining({ provider: 'openai', model: 'model-x', embeddingModel: '',
            baseUrl: 'https://api.openai.com/v1', apiKey: 'test-key-not-real' }));
        // A missing profile is the default one (agents written for "smart" still work)
        expect(resolveAIProfile(ai, 'missing')).toEqual(expect.objectContaining({ configured: false, provider: 'ollama' }));
        expect(supportedProviders()).toEqual(expect.arrayContaining(['ollama', 'openai', 'groq', 'together', 'lmstudio', 'vllm', 'anthropic', 'gemini', 'fake']));
    });

    it('creates the adapter of each provider, and refuses unknown providers and missing keys clearly', () => {
        const build = (provider: string, apiKey = '') =>
            AIProviderFactory.create({ ...resolveAIProfile(ai), provider, apiKey, baseUrl: 'http://127.0.0.1:9' }, ai);
        expect(build('ollama')).toBeInstanceOf(OllamaProvider);
        expect(build('lmstudio')).toBeInstanceOf(OpenAICompatibleProvider);
        expect(build('vllm')).toBeInstanceOf(OpenAICompatibleProvider);
        expect(build('groq', 'test-key')).toBeInstanceOf(OpenAICompatibleProvider);
        expect(build('anthropic', 'test-key')).toBeInstanceOf(AnthropicProvider);
        expect(build('gemini', 'test-key')).toBeInstanceOf(GeminiProvider);
        expect(build('fake')).toBeInstanceOf(FakeProvider);
        expect(() => build('carrier-pigeon')).toThrow('not supported');
        expect(() => build('openai')).toThrow('TENSHI_AI_OPENAI_API_KEY');
        expect(() => build('together')).toThrow('TENSHI_AI_TOGETHER_API_KEY');
    });

    it('caches one provider per profile, can be replaced (tests, own adapters) and wraps the fallback', async () => {
        Object.assign(ai, normalizeAIConfig({ PROVIDER: 'fake', PROFILES: { backup: { PROVIDER: 'fake', MODEL: 'fake-backup' } } }));
        expect(AIProviderFactory.forProfile('default')).toBe(AIProviderFactory.forProfile());
        expect(getAIClient('fast')).toBe(getAIClient('fast'));

        const mine = new FakeProvider({ name: 'mine' });
        AIProviderFactory.useProvider(mine, 'fast');
        expect(AIProviderFactory.forProfile('fast')).toBe(mine);
        AIProviderFactory.useProvider(null, 'fast');
        expect(AIProviderFactory.forProfile('fast')).not.toBe(mine);

        AIProviderFactory.reset();
        ai.FALLBACK_PROFILE = 'backup';
        const wrapped = AIProviderFactory.forProfile('default');
        expect(wrapped).toBeInstanceOf(FallbackProvider);
        expect(AIProviderFactory.forProfile('backup')).toBeInstanceOf(FakeProvider);
    });

    it('the fallback answers when the primary is down, never for errors it would repeat', async () => {
        const primary = new FakeProvider({ name: 'primary', replies: [{ error: new AIError('unavailable', 'down') }, { error: new AIError('bad_request', 'bad') }] });
        const fallback = new FakeProvider({ name: 'backup', replies: ['from backup', 'stream backup'] });
        const provider = new FallbackProvider(primary, fallback);
        const answer = await provider.chat({ messages: [{ role: 'user', content: 'x' }], model: 'primary-model' });
        expect(answer).toEqual(expect.objectContaining({ text: 'from backup', provider: 'backup', model: 'fake-chat' }));
        await expect(provider.chat({ messages: [] })).rejects.toMatchObject({ code: 'bad_request' });
        primary.reply({ error: new AIError('timeout', 'slow') });
        expect((await provider.chatStream({ messages: [] }, () => undefined)).text).toBe('stream backup');
        // Embeddings never mix models
        expect((await provider.embed({ input: ['a'] })).provider).toBe('primary');
        expect(provider.capabilities.streaming).toBe(true);
    });

    it('warns at startup about profiles that cannot work (key names only)', () => {
        Object.assign(ai, normalizeAIConfig({ PROVIDER: 'openai', MODEL: 'm', PROFILES: { local: { PROVIDER: 'nope' } }, FALLBACK_PROFILE: '' }));
        const modules = ConfigManager.getInstance().getConfig().MODULES;
        modules.ai = true;
        const warnings = aiConfigurationWarnings();
        expect(warnings).toEqual(expect.arrayContaining([
            expect.stringContaining('AI.PROVIDERS.OPENAI.API_KEY is empty (set TENSHI_AI_OPENAI_API_KEY)'),
            expect.stringContaining('the provider "nope" of the profile "local" is not supported'),
        ]));
        ai.FALLBACK_PROFILE = 'ghost';
        expect(aiConfigurationWarnings()).toEqual(['AI.FALLBACK_PROFILE "ghost" is not a profile of AI.PROFILES']);
        // With the module ai off there is nothing to warn about
        modules.ai = false;
        expect(aiConfigurationWarnings()).toEqual([]);
        modules.ai = true;
        expect(profileProblems({ ...resolveAIProfile(ai), provider: 'openai_compatible', baseUrl: '', model: '' }))
            .toEqual(expect.arrayContaining([expect.stringContaining('BASE_URL is empty'), expect.stringContaining('no MODEL')]));
    });
});

describe('AI configuration', () => {
    it('fills a configuration without AI section with safe defaults (off, local Ollama, no keys)', () => {
        const config = normalizeConfig({});
        expect(config.MODULES.ai).toBe(false);
        expect(config.AI).toEqual(expect.objectContaining({ PROVIDER: 'ollama', FALLBACK_PROFILE: '', TIMEOUT_MS: 60000,
            MAX_RETRIES: 2, MAX_CONCURRENCY: 4, PROFILES: {}, PROVIDERS: {}, PRICES: {} }));
        expect(config.AI.USAGE.PERSIST).toBe(true);
        expect(config.AI.RATE_LIMIT).toEqual({ ENABLED: true, MAX_REQUESTS: 30, WINDOW_SECONDS: 60 });
        // MAX_OUTPUT_TOKENS and MAX_MESSAGES bound every call (guardrail consumption, OWASP LLM06)
        expect(config.AI.LIMITS).toEqual({ MAX_INPUT_CHARS: 8000, MAX_DOCUMENT_CHARS: 200000, MAX_EMBED_TEXTS: 64, MAX_OUTPUT_TOKENS: 4096, MAX_MESSAGES: 200 });
        // HYBRID went away (the RAG is hybrid whenever the module embeddings is on); RRF_K is the k of the fusion.
        // REQUIRE_CITATIONS (an answer without a citation is not given as a fact)
        expect(config.AI.RAG).toEqual({ CHUNK_SIZE: 800, CHUNK_OVERLAP: 100, TOP_K: 4, RRF_K: 60, REQUIRE_CITATIONS: true, MIN_SIMILARITY: 0.35 });
        // 3.1.19: the files first, the web off and without a provider
        expect(config.AI.KNOWLEDGE.DEFAULTS).toEqual({ SOURCES: { MODE: 'choice', DEFAULT: true }, GENERAL: { MODE: 'choice', DEFAULT: true }, WEB: { MODE: 'choice', DEFAULT: false },
            APP: { MODE: 'choice', DEFAULT: true, LEVEL: 'approve' } });
        // 3.1.23: the agents use the model of the chat, examined before it works in the app
        expect(config.AI.AGENTS).toEqual(expect.objectContaining({ PROFILE: '', MAX_TOOLS: 40, EXAM: { MODE: 'required', MIN_PERCENT: 80, RUNS: 2, AUTO: 'free', CHAT: { MODE: 'required', MIN_PERCENT: 95 } } }));
        expect(config.AI.WEB).toEqual({
            PROVIDER: 'none', PROFILE: '', BASE_URL: '', RESULTS: 4, TIMEOUT_MS: 8000, MAX_QUERY_CHARS: 300, MAX_SNIPPET_CHARS: 500,
            USD_PER_SEARCH: 0.01, CONTACT: '',
        });
        // The chat: its attachments and (3.1.18) the context of a conversation, against the window of each profile
        expect(config.AI.CHAT).toEqual({ MAX_ATTACHMENTS: 5, ON_LEAVE: "finish", PICKER: "tiers", CONTEXT: { AUTO_SUMMARY: true, SUMMARY_AT: 80, KEEP_MESSAGES: 4, SUMMARY_MAX_TOKENS: 600 } });
        expect(config.AI.CONTEXT_TOKENS).toBe(8192);
        expect(config.AI.PROMPTS).toEqual({ SEED_DIRS: ['src/prompts'], CACHE_SECONDS: 30 });
        expect(config.AI.EVALS).toEqual({ DIR: 'evals', MIN_CASES: 10, BOOTSTRAP_SAMPLES: 1000, CONFIDENCE: 0.95, SEED: 42 });
        expect(config.AI.GUARDRAILS.ENABLED).toBe(true);
        expect(config.AI.GUARDRAILS.PROMPT_INJECTION).toEqual({ ENABLED: true, MODE: 'block' });
        expect(config.AI.GUARDRAILS.SENSITIVE_DATA).toEqual({ ENABLED: true, INPUT: true, OUTPUT: true, PII: false });
        expect(config.EMAIL.BREVO_API_KEY).toBe('');
        expect(normalizeAIConfig({ PROVIDER: ' OpenAI ', TEMPERATURE: -1, MAX_RETRIES: 0 })).toEqual(expect.objectContaining({ PROVIDER: 'openai', TEMPERATURE: 0.2, MAX_RETRIES: 0 }));
    });

    it('takes the provider keys from TENSHI_AI_<PROVIDER>_API_KEY / _BASE_URL and the Brevo key from its variable', () => {
        const config: any = { AI: { PROVIDERS: { OPENAI: { API_KEY: '' } } }, EMAIL: {} };
        const applied = applyEnvOverrides(config, {
            TENSHI_AI_OPENAI_API_KEY: 'test-key-openai', TENSHI_AI_OPENAI_COMPATIBLE_BASE_URL: 'http://10.0.0.5:8000/v1',
            TENSHI_AI_ANTHROPIC_API_KEY: 'test-key-anthropic', TENSHI_EMAIL_BREVO_API_KEY: 'test-key-brevo', TENSHI_AI_: 'ignored',
        } as any);
        expect(config.AI.PROVIDERS.OPENAI.API_KEY).toBe('test-key-openai');
        expect(config.AI.PROVIDERS.OPENAI_COMPATIBLE.BASE_URL).toBe('http://10.0.0.5:8000/v1');
        expect(config.AI.PROVIDERS.ANTHROPIC.API_KEY).toBe('test-key-anthropic');
        expect(config.EMAIL.BREVO_API_KEY).toBe('test-key-brevo');
        expect(applied).toEqual(expect.arrayContaining(['TENSHI_AI_OPENAI_API_KEY', 'TENSHI_EMAIL_BREVO_API_KEY']));
        expect(applied.join(' ')).not.toContain('test-key');
    });

    it('the production guard refuses the fake provider and development values of the AI keys', () => {
        const config = normalizeConfig({ MODULES: { ai: true }, AI: { PROVIDER: 'ollama', PROFILES: { embeddings: { PROVIDER: 'fake' } },
                                               PROVIDERS: { OPENAI: { API_KEY: 'dev-only-openai' } } } });
        const problems = findProductionConfigProblems(config, null);
        expect(problems).toEqual(expect.arrayContaining([
            'AI.PROVIDER (or a profile of AI.PROFILES) is "fake", the test provider',
            'AI.PROVIDERS.OPENAI.API_KEY is a development-only value',
        ]));
        config.MODULES.ai = false;
        expect(findProductionConfigProblems(config, null)).not.toContain('AI.PROVIDER (or a profile of AI.PROFILES) is "fake", the test provider');
    });
});
