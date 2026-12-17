import { normalizeAIConfig } from '@TenshiJS/config/ConfigManager';
import { aiConfigProblems, searchProfileOf } from '@TenshiJS/ai/AIConfig';
import { resetAI, useUsageRecorder } from '@TenshiJS/ai/AI';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { AnthropicProvider } from '@TenshiJS/ai/providers/AnthropicProvider';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { FallbackProvider } from '@TenshiJS/ai/providers/FallbackProvider';
import { AIUsageEntry } from '@TenshiJS/ai/usage/UsageRecorder';
import { ClaudeSearch } from '@TenshiJS/ai/web/ClaudeSearch';
import { TavilySearch } from '@TenshiJS/ai/web/TavilySearch';
import { WikipediaSearch } from '@TenshiJS/ai/web/WikipediaSearch';
import { cleanResults, WebSearchError } from '@TenshiJS/ai/web/WebSearch';
import { webSearchMargin, webSearchUsd } from '@TenshiJS/ai/margin/WebSearchMargin';

/*
    3.1.26: the two searches of the web that need nothing installed. Wikipedia (free, without a key) and the one of Claude, against
    answers with the shape their APIs document: no request leaves this file.
*/

const haiku = { PROVIDER: 'ollama', MODEL: 'small', PROFILES: { search: { PROVIDER: 'anthropic', MODEL: 'claude-haiku-5-5' } },
                PRICES: { 'claude-haiku-5-5': { INPUT_PER_MILLION: 0.1, OUTPUT_PER_MILLION: 0.5 } } };
const aiOf = (raw: Record<string, unknown>) => normalizeAIConfig({ ...haiku, ...raw });
const jsonOf = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('Wikipedia: the search of the web without a key (3.1.26)', () => {
    const page = (pageid: number, index: number, title: string, extract: string) => ({ pageid, index, title, extract, fullurl: `https://es.wikipedia.org/wiki/${title}` });
    const settings = aiOf({ WEB: { PROVIDER: 'wikipedia', CONTACT: ' https://shop.example/contact ' } }).WEB;
    let fetchSpy: jest.SpyInstance;
    beforeEach(() => { fetchSpy = jest.spyOn(globalThis, 'fetch'); });
    afterEach(() => fetchSpy.mockRestore());
    const asked = (call: number): URL => fetchSpy.mock.calls[call][0];

    it('asks the Wikipedia of the language of the person, says who calls, and brings the first lines and the piece that matched', async () => {
        fetchSpy.mockResolvedValueOnce(jsonOf({ query: {
            search: [{ pageid: 2, snippet: 'Se paga el <span class="searchmatch">aguinaldo</span> en diciembre &amp; enero' }],
            pages: [page(1, 2, 'Salario', 'El salario es un pago.'), page(2, 1, 'Aguinaldo', 'El aguinaldo es un pago   extra.')],
        } }));
        const results = await new WikipediaSearch(settings).search('¿Cuándo se paga el "aguinaldo"? -secreto insource:/x/', 4, { language: 'es' });
        expect(results).toEqual([
            { title: 'Aguinaldo', url: 'https://es.wikipedia.org/wiki/Aguinaldo', snippet: 'El aguinaldo es un pago extra. … Se paga el aguinaldo en diciembre enero' },
            { title: 'Salario', url: 'https://es.wikipedia.org/wiki/Salario', snippet: 'El salario es un pago.' },
        ]);
        expect(asked(0).host).toBe('es.wikipedia.org');
        // Nothing of the question is read as an order of their search
        expect(asked(0).searchParams.get('gsrsearch')).not.toMatch(/["?:¿/]|-secreto/);
        expect(fetchSpy.mock.calls[0][1].headers['User-Agent']).toBe('TenshiBot/2.1 (https://shop.example/contact)');
    });

    it('with nothing found it asks for any of the long words; each language has its edition', async () => {
        fetchSpy.mockImplementation(async () => jsonOf({ batchcomplete: true }));
        expect(await new WikipediaSearch(settings).search('how long do croissants last', 4, { language: 'en' })).toEqual([]);
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(asked(1).searchParams.get('gsrsearch')).toBe('long OR croissants OR last');
        for (const [language, host] of [['pt-BR', 'pt'], ['ja', 'ja'], ['zh-CN', 'zh'], ['xx', 'en']]) {
            fetchSpy.mockClear();
            await new WikipediaSearch(settings).search('x', 4, { language });
            expect(asked(0).host).toBe(`${host}.wikipedia.org`);
        }
        fetchSpy.mockClear();
        await new WikipediaSearch(settings).search('什么是增值税？', 4, { language: 'zh-CN' });
        expect(asked(0).searchParams.get('gsrsearch')).toBe('增值税');
        fetchSpy.mockClear();
        expect(await new WikipediaSearch(settings).search('¿?', 4, { language: 'es' })).toEqual([]);
        expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('a search that is busy, down or answers an error fails as a search, never as an answer without it', async () => {
        const search = () => new WikipediaSearch(settings).search('aguinaldo', 4);
        fetchSpy.mockResolvedValueOnce(jsonOf('busy', 429));
        await expect(search()).rejects.toThrow('answered 429');
        fetchSpy.mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
        await expect(search()).rejects.toBeInstanceOf(WebSearchError);
        fetchSpy.mockResolvedValueOnce(jsonOf({ error: { code: 'maxlag', info: 'x' } }));
        await expect(search()).rejects.toThrow('maxlag');
    });
});

describe('Tavily: the whole web with any model, with a free plan (3.1.27)', () => {
    const tavily = (over: Record<string, unknown> = {}) => aiOf({ WEB: { PROVIDER: 'tavily', USD_PER_SEARCH: 0.008 }, PROVIDERS: { TAVILY: { API_KEY: 'test-key' } }, MARGIN: { MIN_PERCENT: 30 }, ...over });
    let fetchSpy: jest.SpyInstance;
    const rows: AIUsageEntry[] = [];
    beforeEach(() => {
        rows.length = 0;
        fetchSpy = jest.spyOn(globalThis, 'fetch');
        useUsageRecorder({ record: async (entry: AIUsageEntry) => { rows.push(entry); } } as any);
    });
    afterEach(() => { fetchSpy.mockRestore(); resetAI(); });

    it('asks with the key of the platform, sends only the question, and brings the pages', async () => {
        fetchSpy.mockResolvedValueOnce(jsonOf({ results: [{ title: 'Gyms', url: 'https://gym.example/', content: 'From 25,000 a month.', score: 0.9 }, { title: 'Bad', url: 'javascript:alert(1)', content: 'x' }] }));
        expect(await new TavilySearch(tavily()).search('price of  gyms', 4, { language: 'es', userId: 'u1' })).toEqual([{ title: 'Gyms', url: 'https://gym.example/', snippet: 'From 25,000 a month.' }]);
        const [url, init] = fetchSpy.mock.calls[0];
        expect(String(url)).toBe('https://api.tavily.com/search');
        expect(init).toEqual(expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer test-key' }) }));
        expect(JSON.parse(init.body)).toEqual({ query: 'price of gyms', max_results: 4, search_depth: 'basic', safe_search: true });
        expect(rows).toEqual([expect.objectContaining({ purpose: 'chat:web', provider: 'tavily', userId: 'u1', costUsd: 0.008 })]);
    });

    it('a used up plan or a missing key fails as a search, and the key is never in the message', async () => {
        fetchSpy.mockResolvedValueOnce(jsonOf({ detail: { error: 'limit' } }, 432));
        await expect(new TavilySearch(tavily()).search('x', 4)).rejects.toThrow('answered 432');
        expect(rows).toEqual([]);
        await expect(new TavilySearch(tavily({ PROVIDERS: {} })).search('x', 4)).rejects.toBeInstanceOf(WebSearchError);
        expect(aiConfigProblems(tavily({ PROVIDERS: {} }))).toEqual(expect.arrayContaining([expect.stringContaining('TENSHI_AI_TAVILY_API_KEY')]));
        expect(aiConfigProblems(tavily()).filter(problem => problem.includes('AI.WEB'))).toEqual([]);
    });

    it('never at a loss: its price covers each search; with the free plan only, it costs nothing', () => {
        expect(webSearchMargin(tavily(), 1, 0.0014)).toEqual(expect.objectContaining({ blocked: true, minCredits: 9, provider: 'tavily' }));
        expect(webSearchMargin(tavily(), 9, 0.0014)).toEqual(expect.objectContaining({ blocked: false }));
        expect(webSearchMargin(tavily({ WEB: { PROVIDER: 'tavily', USD_PER_SEARCH: 0 } }), 0, null)).toEqual(expect.objectContaining({ blocked: false, minCredits: 0 }));
    });
});

describe('the search of the web of Claude, for the chat of any model (3.1.26)', () => {
    const found = (url: string, title: string) => ({ type: 'web_search_result', url, title, encrypted_content: 'xx', page_age: 'April 30, 2026' });
    const cites = (url: string, title: string, text: string) => ({ type: 'web_search_result_location', url, title, encrypted_index: 'yy', cited_text: text });
    const ANSWER = {
        model: 'claude-haiku-5-5', stop_reason: 'end_turn',
        content: [
            { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'aguinaldo' } },
            { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [found('https://a.example/1', 'First'), found('https://b.example/2', 'Second'), found('javascript:alert(1)', 'Bad')] },
            { type: 'text', text: 'It is paid before December 20.', citations: [cites('https://b.example/2', 'Second', 'must be paid in the first twenty days')] },
        ],
        usage: { input_tokens: 9000, output_tokens: 120, server_tool_use: { web_search_requests: 1 } },
    };
    const providerOf = (answer: unknown, status = 200, model = 'claude-haiku-5-5') => {
        const fetchImpl = jest.fn(async () => ({ ok: status < 300, status, text: async () => JSON.stringify(answer) }));
        return { fetchImpl, provider: new AnthropicProvider({ name: 'anthropic', baseUrl: 'https://api.example', apiKey: 'test-key', model, embeddingModel: '', temperature: 0.2,
            maxTokens: 500, timeoutMs: 1000, maxRetries: 0, retryBaseDelayMs: 1, maxConcurrency: 2, fetchImpl: fetchImpl as any, sleep: async () => undefined }) };
    };

    it('searches once and brings the pages, the cited ones first with what was said of them', async () => {
        const { provider, fetchImpl } = providerOf(ANSWER);
        const answer = await provider.searchWeb('When is it paid?', 4);
        expect(answer).toEqual(expect.objectContaining({ searches: 1, provider: 'anthropic', model: 'claude-haiku-5-5' }));
        expect(cleanResults(answer.results, 4, aiOf({}).WEB)).toEqual([
            { title: 'Second', url: 'https://b.example/2', snippet: 'It is paid before December 20. — must be paid in the first twenty days' },
            { title: 'First', url: 'https://a.example/1', snippet: '' },
        ]);
        const sent = JSON.parse((fetchImpl.mock.calls as any)[0][1].body);
        expect(sent).toEqual(expect.objectContaining({ tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }], output_config: { effort: 'low' },
                                                        messages: [{ role: 'user', content: 'When is it paid?' }] }));
        // A model before the 5.x generation does not know the effort
        const older = providerOf(ANSWER, 200, 'claude-haiku-4-5');
        await older.provider.searchWeb('x', 4);
        expect(JSON.parse((older.fetchImpl.mock.calls as any)[0][1].body)).not.toHaveProperty('output_config');
    });

    it('a search that failed is an error; one that found nothing is an empty list', async () => {
        const result = (content: unknown) => ({ ...ANSWER, content: [{ type: 'web_search_tool_result', tool_use_id: 'x', content }] });
        await expect(providerOf(result({ type: 'web_search_tool_result_error', error_code: 'unavailable' })).provider.searchWeb('x', 4)).rejects.toMatchObject({ code: 'server_error' });
        await expect(providerOf(result({ type: 'web_search_tool_result_error', error_code: 'too_many_requests' })).provider.searchWeb('x', 4)).rejects.toMatchObject({ code: 'rate_limited' });
        expect((await providerOf(result([])).provider.searchWeb('x', 4)).results).toEqual([]);
    });

    it('its usage has the tokens and what each search costs; another provider cannot do it', async () => {
        const rows: AIUsageEntry[] = [];
        const recorder = { record: async (entry: AIUsageEntry) => { rows.push(entry); return null; } };
        const { provider } = providerOf(ANSWER);
        const clientOf = (one: any) => new AIClient(one, { profile: 'search', recorder: recorder as any, prices: haiku.PRICES as any });
        await clientOf(provider).searchWeb('x', 4, 0.01, { purpose: 'chat:web', userId: 'u1' });
        expect(rows[0]).toEqual(expect.objectContaining({ purpose: 'chat:web', userId: 'u1', status: 'ok' }));
        expect(rows[0].costUsd).toBeCloseTo(0.01 + (9000 * 0.1 + 120 * 0.5) / 1_000_000, 8);
        // With another provider for when it is down, the search is still the one of Claude
        expect((await clientOf(new FallbackProvider(provider, new FakeProvider({}))).searchWeb('x', 4, 0.01, { purpose: 'chat:web', userId: null })).searches).toBe(1);
        await expect(clientOf(new FakeProvider({})).searchWeb('x', 4, 0.01, { purpose: 'chat:web', userId: null })).rejects.toMatchObject({ code: 'not_supported' });
    });

    it('it uses the profile of the configuration, or the first one of Claude; without one the start says so', async () => {
        expect(searchProfileOf(aiOf({}))).toBe('search');
        expect(searchProfileOf(aiOf({ WEB: { PROFILE: 'default' } }))).toBeNull();
        expect(searchProfileOf(aiOf({ PROFILES: {} }))).toBeNull();
        expect(aiConfigProblems(aiOf({ WEB: { PROVIDER: 'claude' } })).filter(problem => problem.includes('AI.WEB'))).toEqual([]);
        expect(aiConfigProblems(aiOf({ PROFILES: {}, WEB: { PROVIDER: 'claude' } }))).toEqual(expect.arrayContaining([expect.stringContaining('needs an AI profile of the provider "anthropic"')]));
        await expect(new ClaudeSearch(aiOf({ PROFILES: {}, WEB: { PROVIDER: 'claude' } })).search('x', 4)).rejects.toBeInstanceOf(WebSearchError);
    });

    it('never at a loss: a price that does not cover the search turns it off, and says the smallest one that does', () => {
        const claude = aiOf({ WEB: { PROVIDER: 'claude' }, MARGIN: { MIN_PERCENT: 30 } });
        expect(webSearchUsd(claude)).toBeCloseTo(0.0116, 6);
        expect(webSearchMargin(claude, 1, 0.0014)).toEqual(expect.objectContaining({ blocked: true, reason: 'below_margin', minCredits: 12, credits: 1 }));
        expect(webSearchMargin(claude, 12, 0.0014)).toEqual(expect.objectContaining({ blocked: false, reason: null }));
        expect(webSearchMargin(claude, 12, null)).toEqual(expect.objectContaining({ blocked: true, reason: 'no_credit_value' }));
        expect(webSearchMargin(aiOf({ WEB: { PROVIDER: 'claude' }, PRICES: {} }), 12, 0.0014)).toEqual(expect.objectContaining({ blocked: true, reason: 'no_price' }));
        expect(webSearchMargin(aiOf({ WEB: { PROVIDER: 'wikipedia' } }), 0, 0.0014)).toBeNull();
    });
});
