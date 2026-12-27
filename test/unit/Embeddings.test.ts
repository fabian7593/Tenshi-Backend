import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import ConfigManager, { normalizeEmbeddingsConfig, normalizeMatcherConfig, DEFAULT_LOCAL_EMBEDDING_MODEL, LocalEmbeddingsConfig } from '@TenshiJS/config/ConfigManager';
import { findProductionConfigProblems } from '@TenshiJS/config/StartupGuard';
import { AIClient } from '@TenshiJS/ai/AIClient';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { MemoryUsageRecorder } from '@TenshiJS/ai/usage/UsageRecorder';
import { resetAI } from '@TenshiJS/ai/AI';
import { cosineSimilarity } from '@TenshiJS/ai/rag/Retrieval';
import { EmbeddingsError, normalizeVector } from '@TenshiJS/embeddings/EmbeddingTypes';
import { FakeEmbedder } from '@TenshiJS/embeddings/FakeEmbedder';
import { AIEmbedder } from '@TenshiJS/embeddings/AIEmbedder';
import { LocalOnnxEmbedder, LocalRuntime, meanPool, packageRuntime, truncateEncoding } from '@TenshiJS/embeddings/LocalOnnxEmbedder';
import { downloadLocalModel, huggingFaceFileUrl, localModelFiles, missingLocalModelFiles, pinsOf, RECOMMENDED_LOCAL_MODEL, sha256OfFile } from '@TenshiJS/embeddings/LocalModelFiles';
import { embeddingsProblems, embeddingsWarnings, isPackageInstalled } from '@TenshiJS/embeddings/EmbeddingsSettings';
import { activeEmbedder, createEmbedder, isEmbeddingsActive, useEmbedder } from '@TenshiJS/embeddings/EmbedderFactory';
import { embeddingSources, registerEmbeddingSource, unregisterEmbeddingSource } from '@TenshiJS/embeddings/EmbeddingSources';
import * as indexModule from '@TenshiJS/embeddings/EmbeddingIndex';
import { progressOf } from '@TenshiJS/embeddings/EmbeddingIndex';
import HttpAction from '@TenshiJS/helpers/HttpAction';
import { EmbeddingModel } from '@TenshiJS/entity/EmbeddingModel';
import { ModuleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { embeddingsModule } from '@TenshiJS/builtin/embeddings/EmbeddingsModule';
import { embeddingModelToResponse, embeddingsStatusToResponse } from '@TenshiJS/builtin/embeddings/dtos/EmbeddingsDTO';
import EmbeddingsController from '@TenshiJS/builtin/embeddings/controllers/EmbeddingsController';
import { vectorPrivacyHandler } from '@TenshiJS/builtin/ai/privacy/VectorPrivacy';
import { fakeResponse } from '../support/http';
import { FakeSession, TINY_VOCAB, tinyTokenizerJson, writeTinyModel } from '../support/embeddingFixtures';
import { readSampleConfig } from '../support/testConfig';

/*
    The embeddings without a database: the three providers (the local one with a fake ONNX session and
    the real tokenizer reading a tokenizer.json of nine words), the files of the local model and its
    download (with a fake fetch: nothing leaves the machine), the rules of the start, the cost warning
    of the provider "ai" and the factory.
*/

const config = ConfigManager.getInstance().getConfig();
const TMP = path.resolve(__dirname, '../../.tmp-test', `embeddings-unit-${process.pid}`);
const localSettings = (folder: string, extra: Partial<LocalEmbeddingsConfig> = {}): LocalEmbeddingsConfig =>
    ({ ...normalizeEmbeddingsConfig({}).LOCAL, PATH: folder, DIMENSIONS: 3, ...extra });

/** A runtime with the real tokenizer and a fake session; it counts the sessions it creates. */
function fakeRuntime(session: FakeSession) {
    const created: Array<{ file: string; threads: number }> = [];
    const runtime: LocalRuntime = {
        tokenizer: (json, tokenizerConfig) => packageRuntime().tokenizer(json, tokenizerConfig),
        session: async (file, threads) => { created.push({ file, threads }); return session; },
        int64Tensor: (values, dims) => ({ data: values, dims }),
    };
    return { runtime, created };
}

afterAll(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
    useEmbedder(null);
    resetAI();
});

describe('the configuration of the embeddings', () => {
    it('fills every key with the local multilingual model, and keeps an unknown provider so the rules refuse it', () => {
        const filled = normalizeEmbeddingsConfig(undefined);
        expect(filled).toEqual(expect.objectContaining({ PROVIDER: 'local', BATCH_SIZE: 32, AI_PROFILE: 'embeddings', FAKE_DIMENSIONS: 384 }));
        expect(filled.LOCAL).toEqual(expect.objectContaining({
            MODEL: DEFAULT_LOCAL_EMBEDDING_MODEL, MODEL_FILE: 'model_optimized.onnx', DIMENSIONS: 384, MAX_TOKENS: 128, QUERY_PREFIX: '', THREADS: 0,
        }));
        const written = normalizeEmbeddingsConfig({ PROVIDER: ' AI ', BATCH_SIZE: 0, LOCAL: { DIMENSIONS: 'x', QUERY_PREFIX: 'query: ', THREADS: -2 }, AI_PROFILE: ' ' });
        expect(written).toEqual(expect.objectContaining({ PROVIDER: 'ai', BATCH_SIZE: 32, AI_PROFILE: 'embeddings' }));
        expect(written.LOCAL).toEqual(expect.objectContaining({ DIMENSIONS: 384, QUERY_PREFIX: 'query: ', THREADS: 0 }));
        expect(normalizeEmbeddingsConfig({ PROVIDER: 'cloud' }).PROVIDER).toBe('cloud');
        // The development configuration: local by default, with its warning written in the file
        expect(config.EMBEDDINGS.LOCAL.MODEL).toBe(RECOMMENDED_LOCAL_MODEL.model);
        const file = readSampleConfig();
        expect(file.EMBEDDINGS.PROVIDER).toBe('local');
        expect(file.EMBEDDINGS['//']).toMatch(/PROVIDER ai: WARNING, every text is SENT .* SPENDS tokens/);
    });

    it('fills the thresholds of the matcher, with a default profile and the defaults for a broken pair', () => {
        expect(normalizeMatcherConfig(undefined).PROFILES.default).toEqual({ EMBEDDINGS: { COVERS: 0.75, PARTIAL: 0.5 }, KEYWORDS: { COVERS: 0.8, PARTIAL: 0.4 } });
        const written = normalizeMatcherConfig({ PROFILES: { skills: { EMBEDDINGS: { COVERS: 0.9, PARTIAL: 0.7 }, KEYWORDS: { COVERS: 0.2, PARTIAL: 0.5 } } } });
        expect(written.PROFILES.skills).toEqual({ EMBEDDINGS: { COVERS: 0.9, PARTIAL: 0.7 }, KEYWORDS: { COVERS: 0.8, PARTIAL: 0.4 } });
        expect(normalizeMatcherConfig({ PROFILES: { x: { EMBEDDINGS: { COVERS: 2, PARTIAL: 0 } } } }).PROFILES.x.EMBEDDINGS).toEqual({ COVERS: 0.75, PARTIAL: 0.5 });
        expect(Object.keys(written.PROFILES)).toEqual(['default', 'skills']);
    });

    it('refuses the fake embeddings in production, only while the module is on', () => {
        const production = JSON.parse(JSON.stringify(config));
        production.EMBEDDINGS.PROVIDER = 'fake';
        production.MODULES.embeddings = true;
        expect(findProductionConfigProblems(production, {})).toContain('EMBEDDINGS.PROVIDER is "fake", the test provider of the embeddings');
        production.MODULES.embeddings = false;
        expect(findProductionConfigProblems(production, {})).not.toContain('EMBEDDINGS.PROVIDER is "fake", the test provider of the embeddings');
    });
});

describe('the rules of the start and the warning of the provider "ai"', () => {
    const withProvider = (provider: string, local: Partial<LocalEmbeddingsConfig> = {}) =>
        ({ ...config, EMBEDDINGS: { ...config.EMBEDDINGS, PROVIDER: provider, LOCAL: { ...config.EMBEDDINGS.LOCAL, ...local } } } as any);
    const on = () => true;
    const off = () => false;

    it('local needs its two packages and the files of its model, and says how to get them (never downloads them)', () => {
        const missing = embeddingsProblems(withProvider('local', { PATH: path.join(TMP, 'nothing-here') }), on, () => false);
        expect(missing).toHaveLength(2);
        expect(missing[0]).toBe('EMBEDDINGS.PROVIDER "local" needs the packages onnxruntime-node and @huggingface/tokenizers (not installed by default): run npm install onnxruntime-node @huggingface/tokenizers');
        expect(missing[1]).toContain('needs the files of the model Qdrant/paraphrase-multilingual-MiniLM-L12-v2-onnx-Q');
        expect(missing[1]).toContain('missing: model_optimized.onnx, tokenizer.json');
        expect(missing[1]).toContain('npm run embeddings:download -- --yes (the recommended model is about 240 MB, Apache-2.0)');

        const folder = path.join(TMP, 'rules-model');
        writeTinyModel(folder);
        expect(embeddingsProblems(withProvider('local', { PATH: folder }), on, () => true)).toEqual([]);
        expect(embeddingsProblems(withProvider('local', { PATH: folder }), on, name => name !== 'onnxruntime-node'))
            .toEqual(['EMBEDDINGS.PROVIDER "local" needs the packages onnxruntime-node (not installed by default): run npm install onnxruntime-node']);
    });

    it('ai needs the module ai; fake needs nothing; any other provider is refused', () => {
        expect(embeddingsProblems(withProvider('ai'), off)).toEqual(['EMBEDDINGS.PROVIDER "ai" makes its calls through the AI layer: set MODULES.ai to true, or EMBEDDINGS.PROVIDER to "local"']);
        expect(embeddingsProblems(withProvider('ai'), on)).toEqual([]);
        expect(embeddingsProblems(withProvider('fake'), off)).toEqual([]);
        expect(embeddingsProblems(withProvider('cloud'), on)).toEqual(['EMBEDDINGS.PROVIDER "cloud" is not one of local, ai, fake']);
    });

    it('the provider "ai" warns that the texts leave the server and spend tokens; local and fake do not', () => {
        const [warning] = embeddingsWarnings(withProvider('ai'));
        expect(warning).toContain('every text of the RAG and of the semantic matcher is SENT to the AI provider of the profile "embeddings"');
        expect(warning).toContain('SPENDS tokens and AI credits');
        expect(warning).toContain('"local" keeps the texts on this server for free');
        expect(embeddingsWarnings(withProvider('local'))).toEqual([]);
        expect(embeddingsWarnings(withProvider('fake'))).toEqual([]);
        // The status of the admin says it too
        const status = embeddingsStatusToResponse({ provider: 'ai', model: 'ai:fake/x', sendsTextOutside: true, active: null, percent: 0, vectors: 0, models: [] }, warning);
        expect(status).toEqual(expect.objectContaining({ sends_text_outside: true, warning, reindex: null }));
    });

    it('the rules of the modules stop a start with the module on and a provider that cannot work', () => {
        const registry = new ModuleRegistry();
        registry.register(defineModule({ name: 'vector', version: '1', description: '' }), defineModule({ name: 'queue', version: '1', description: '' }), embeddingsModule);
        const broken = { ...withProvider('cloud'), MODULES: { vector: true, queue: true, embeddings: true } };
        expect(registry.problems(broken)).toEqual(['EMBEDDINGS.PROVIDER "cloud" is not one of local, ai, fake']);
        expect(registry.problems({ ...broken, MODULES: { ...broken.MODULES, embeddings: false } })).toEqual([]);
        expect(registry.problems({ ...withProvider('ai'), MODULES: { vector: true, queue: true, embeddings: true } })[0]).toContain('set MODULES.ai to true');
    });

    it('knows whether a package is installed', () => {
        expect(isPackageInstalled('typeorm')).toBe(true);
        expect(isPackageInstalled('@huggingface/tokenizers')).toBe(true);
        expect(isPackageInstalled('a-package-that-does-not-exist-anywhere')).toBe(false);
    });
});

describe('the fake and the AI embeddings', () => {
    it('the fake ones are deterministic unit vectors whose model key says their dimensions', async () => {
        const fake = new FakeEmbedder(16);
        const [a, b, c] = await fake.embed(['refund policy', 'refund policy', 'office hours'], 'document');
        expect(a).toEqual(b);
        expect(a).toHaveLength(16);
        expect(cosineSimilarity(a, a)).toBeCloseTo(1);
        expect(cosineSimilarity(a, c)).toBeLessThan(1);
        expect(fake).toEqual(expect.objectContaining({ provider: 'fake', modelKey: 'fake:hashing-16', sendsTextOutside: false }));
        expect(fake.calls).toEqual([{ texts: ['refund policy', 'refund policy', 'office hours'], purpose: 'document' }]);
        expect(new FakeEmbedder().modelKey).toBe('fake:hashing-384');
        expect(normalizeVector([3, 4])).toEqual([0.6, 0.8]);
        expect(normalizeVector([0, 0])).toEqual([0, 0]);
    });

    it('the AI ones go through AIClient (accounted in ai_usage), send the text outside and are normalized', async () => {
        const recorder = new MemoryUsageRecorder();
        const provider = new FakeProvider({ dimensions: 8, embeddingModel: 'fake-embed-8' });
        const embedder = new AIEmbedder(new AIClient(provider, { profile: 'embeddings', recorder }));
        expect(embedder).toEqual(expect.objectContaining({ provider: 'ai', modelKey: 'ai:fake/fake-embed-8', sendsTextOutside: true }));
        const [vector] = await embedder.embed(['refund days'], 'query', { purpose: 'rag:search', userId: 'u1' });
        expect(vector).toHaveLength(8);
        expect(Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))).toBeCloseTo(1);
        expect(recorder.entries).toEqual([expect.objectContaining({ operation: 'embed', purpose: 'rag:search', userId: 'u1', profile: 'embeddings' })]);
    });
});

describe('the local embeddings (fake ONNX session, real tokenizer)', () => {
    const folder = path.join(TMP, 'local-model');
    beforeAll(() => writeTinyModel(folder));

    it('tokenizes, pads, runs the model and averages only the real tokens of each text', async () => {
        const session = new FakeSession(3);
        const { runtime, created } = fakeRuntime(session);
        const embedder = new LocalOnnxEmbedder(localSettings(folder, { THREADS: 2 }), runtime);
        expect(embedder).toEqual(expect.objectContaining({ provider: 'local', modelKey: `local:${DEFAULT_LOCAL_EMBEDDING_MODEL}`, sendsTextOutside: false }));
        expect(await embedder.embed([], 'document')).toEqual([]);
        expect(created).toEqual([]);

        const vectors = await embedder.embed(['Refund policy', 'Refund policy: 30 days.'], 'document');
        expect(created).toEqual([{ file: path.join(folder, 'model_optimized.onnx'), threads: 2 }]);
        const feeds = session.runs[0];
        // [CLS] refund policy [SEP] [PAD]... and [CLS] refund policy [UNK] 30 days . [SEP]
        expect(feeds.input_ids.dims).toEqual([2, 8]);
        expect([...feeds.input_ids.data].slice(0, 8).map(Number)).toEqual([2, 4, 5, 3, 0, 0, 0, 0]);
        expect([...feeds.attention_mask.data].slice(0, 8).map(Number)).toEqual([1, 1, 1, 1, 0, 0, 0, 0]);
        expect([...feeds.token_type_ids.data].map(Number).every(value => value === 0)).toBe(true);
        // The token vectors are [id, id+1, id+2]: the first text averages the ids 2, 4, 5, 3 only (the pads do not count)
        expect(vectors[0]).toEqual(normalizeVector([3.5, 4.5, 5.5]));
        expect(vectors[1]).toHaveLength(3);
        // The model is loaded once
        await embedder.embed(['days'], 'query');
        expect(created).toHaveLength(1);
    });

    it('cuts long texts at MAX_TOKENS keeping the end mark, writes the prefixes and feeds only the inputs of the model', async () => {
        const session = new FakeSession(3, ['input_ids', 'attention_mask']);
        const embedder = new LocalOnnxEmbedder(localSettings(folder, { MAX_TOKENS: 4, QUERY_PREFIX: 'refund ', DOCUMENT_PREFIX: 'policy ' }), fakeRuntime(session).runtime);
        await embedder.embed(['30 days . 30 days .'], 'query');
        await embedder.embed(['days'], 'document');
        expect(Object.keys(session.runs[0])).toEqual(['input_ids', 'attention_mask']);
        // query: [CLS] refund 30 ... cut to 4 = [CLS] refund 30 [SEP]
        expect([...session.runs[0].input_ids.data].map(Number)).toEqual([2, 4, 7, 3]);
        // document: [CLS] policy days [SEP]
        expect([...session.runs[1].input_ids.data].map(Number)).toEqual([2, 5, 6, 3]);
        expect(truncateEncoding({ ids: [1, 2], attention_mask: [1, 1] }, 5)).toEqual({ ids: [1, 2], attention_mask: [1, 1] });
        expect(truncateEncoding({ ids: [1, 2, 3, 4], attention_mask: [1, 1, 1, 1] }, 3)).toEqual({ ids: [1, 2, 4], attention_mask: [1, 1, 1], token_type_ids: undefined });
    });

    it('uses the sentence vector of the model when it gives one, and refuses a model of other dimensions', async () => {
        const sentence = new LocalOnnxEmbedder(localSettings(folder), fakeRuntime(new FakeSession(3, ['input_ids'], ['sentence_embedding', 'last_hidden_state'])).runtime);
        expect(await sentence.embed(['days'], 'document')).toEqual([normalizeVector([1, 2, 3])]);

        const wrong = new LocalOnnxEmbedder(localSettings(folder, { DIMENSIONS: 384 }), fakeRuntime(new FakeSession(3)).runtime);
        const failure = await wrong.embed(['days'], 'document').catch(error => error);
        expect(failure).toBeInstanceOf(EmbeddingsError);
        expect(failure).toMatchObject({ code: 'BAD_MODEL' });
        expect(failure.message).toContain('gives vectors of 3 numbers, but EMBEDDINGS.LOCAL.DIMENSIONS is 384');
        expect(meanPool({ data: [1, 2], dims: [1, 1, 2] }, [[0]])).toEqual([[0, 0]]);
    });

    it('says the model is missing with the command to get it, and tries to load it again once it is there', async () => {
        const later = path.join(TMP, 'later-model');
        const { runtime, created } = fakeRuntime(new FakeSession(3));
        const embedder = new LocalOnnxEmbedder(localSettings(later), runtime);
        const failure = await embedder.embed(['days'], 'document').catch(error => error);
        expect(failure).toMatchObject({ code: 'MODEL_MISSING' });
        expect(failure.message).toContain('npm run embeddings:download -- --yes');
        writeTinyModel(later, { config: false });
        expect(await embedder.embed(['days'], 'document')).toHaveLength(1);
        expect(created).toHaveLength(1);
    });

    it('works with a tokenizer that gives no token types and a tokenizer.json without padding (pad id 0)', async () => {
        const bare = path.join(TMP, 'bare-model');
        fs.mkdirSync(bare, { recursive: true });
        fs.writeFileSync(path.join(bare, 'tokenizer.json'), '{}');
        fs.writeFileSync(path.join(bare, 'model_optimized.onnx'), 'x');
        const session = new FakeSession(2);
        const runtime: LocalRuntime = {
            tokenizer: () => ({ encode: (text: string) => ({ ids: text.split(' ').map((_, i) => i + 5), attention_mask: [] }) }),
            session: async () => session,
            int64Tensor: (values, dims) => ({ data: values, dims }),
        };
        const embedder = new LocalOnnxEmbedder(localSettings(bare, { DIMENSIONS: 2 }), runtime);
        const vectors = await embedder.embed(['a b c', 'a'], 'document');
        expect(vectors).toHaveLength(2);
        expect([...session.runs[0].input_ids.data].map(Number)).toEqual([5, 6, 7, 5, 0, 0]);
        expect([...session.runs[0].token_type_ids.data].map(Number)).toEqual([0, 0, 0, 0, 0, 0]);
        expect([...session.runs[0].attention_mask.data].map(Number)).toEqual([1, 1, 1, 1, 0, 0]);
    });

    it('the runtime of the packages loads them when first used, and a missing one is a clear error', async () => {
        const made: any[] = [];
        class Tensor { constructor(...args: any[]) { made.push(['tensor', ...args]); } }
        const ort = { Tensor, InferenceSession: { create: async (...args: any[]) => { made.push(['session', ...args]); return { inputNames: [], outputNames: [] }; } } };
        const runtime = packageRuntime((name) => {
            if (name === 'onnxruntime-node') return ort;
            return require('@huggingface/tokenizers');
        });
        expect(runtime.tokenizer(tinyTokenizerJson(), {}).encode('refund', { add_special_tokens: true, return_token_type_ids: true }).ids)
            .toEqual([TINY_VOCAB['[CLS]'], TINY_VOCAB.refund, TINY_VOCAB['[SEP]']]);
        await runtime.session('model.onnx', 0);
        await runtime.session('model.onnx', 4);
        runtime.int64Tensor(new BigInt64Array([1n]), [1, 1]);
        expect(made).toEqual([['session', 'model.onnx', {}], ['session', 'model.onnx', { intraOpNumThreads: 4 }], ['tensor', 'int64', new BigInt64Array([1n]), [1, 1]]]);

        const missing = packageRuntime(() => { throw new Error('Cannot find module'); });
        expect(() => missing.int64Tensor(new BigInt64Array(1), [1])).toThrow('The local embeddings need the package onnxruntime-node: npm install onnxruntime-node');
        let caught: unknown = null;
        try {
            missing.tokenizer({}, {});
        } catch (error) {
            caught = error;
        }
        expect(caught).toMatchObject({ code: 'LIBRARY_MISSING', message: expect.stringContaining('@huggingface/tokenizers') });
        // (an optional peer dependency: a project may have it installed, so a missing one is made up here)
        expect(() => missing.session('model.onnx', 0)).toThrow('need the package onnxruntime-node');
    });
});

describe('the files of the local model and their download (fake fetch)', () => {
    it('finds the folder (relative to the project, or absolute) and the files that are missing', () => {
        const absolute = localModelFiles(localSettings(path.join(TMP, 'abs')));
        expect(absolute).toEqual({
            folder: path.join(TMP, 'abs'), model: path.join(TMP, 'abs', 'model_optimized.onnx'),
            tokenizer: path.join(TMP, 'abs', 'tokenizer.json'), tokenizerConfig: path.join(TMP, 'abs', 'tokenizer_config.json'),
        });
        expect(path.isAbsolute(localModelFiles(localSettings('models/x')).folder)).toBe(true);
        expect(missingLocalModelFiles(localSettings(path.join(TMP, 'abs')))).toEqual(['model_optimized.onnx', 'tokenizer.json']);
        expect(huggingFaceFileUrl('Qdrant/some model', 'a b.json')).toBe('https://huggingface.co/Qdrant/some%20model/resolve/main/a%20b.json');
    });

    it('downloads the missing files into the folder through .part files, keeps the ones there, and stops at a failed answer', async () => {
        const folder = path.join(TMP, 'download');
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, 'tokenizer_config.json'), '{}');
        const asked: string[] = [];
        const lines: string[] = [];
        const fetch = async (url: string) => { asked.push(url); return new Response(`content of ${url.split('/').pop()}`); };
        // Fake content has no pinned hash: this test is about the files and the .part names; the pins have their own tests below
        const downloaded = await downloadLocalModel(localSettings(folder), { fetch, log: line => lines.push(line), pins: null });
        expect(downloaded).toEqual(['model_optimized.onnx', 'tokenizer.json']);
        expect(asked).toEqual([huggingFaceFileUrl(DEFAULT_LOCAL_EMBEDDING_MODEL, 'model_optimized.onnx'), huggingFaceFileUrl(DEFAULT_LOCAL_EMBEDDING_MODEL, 'tokenizer.json')]);
        expect(fs.readFileSync(path.join(folder, 'tokenizer.json'), 'utf8')).toBe('content of tokenizer.json');
        expect(fs.readdirSync(folder).some(name => name.endsWith('.part'))).toBe(false);
        expect(lines).toEqual([UNPINNED_WARNING, 'model_optimized.onnx: downloaded', 'tokenizer.json: downloaded', 'tokenizer_config.json: already there']);

        const failing = async () => new Response('not found', { status: 404 });
        await expect(downloadLocalModel(localSettings(path.join(TMP, 'download-404')), { fetch: failing, log: () => undefined, pins: null }))
            .rejects.toThrow('model_optimized.onnx could not be downloaded from Hugging Face (HTTP 404)');
        const empty = async () => new Response(null, { status: 200 });
        await expect(downloadLocalModel(localSettings(path.join(TMP, 'download-empty')), { fetch: empty, log: () => undefined, pins: null }))
            .rejects.toThrow('(HTTP 200)');
        // Without a log of its own it writes to the console; without a fetch of its own it uses the one of Node (a stand-in here)
        const printed = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const nodeFetch = jest.spyOn(global, 'fetch').mockImplementation(async () => new Response('from the global fetch'));
        try {
            expect(await downloadLocalModel(localSettings(folder), { fetch })).toEqual([]);
            expect(printed).toHaveBeenCalledWith('model_optimized.onnx: already there');
            const viaNode = path.join(TMP, 'download-node');
            expect(await downloadLocalModel(localSettings(viaNode), { log: () => undefined, pins: null })).toEqual(['model_optimized.onnx', 'tokenizer.json', 'tokenizer_config.json']);
            expect(nodeFetch).toHaveBeenCalledTimes(3);
        } finally {
            printed.mockRestore();
            nodeFetch.mockRestore();
        }
    });
});

const UNPINNED_WARNING = 'This model has no pinned revision or hashes: its files are downloaded from the latest version and NOT verified';

describe('the download of the model is pinned: one commit, the SHA-256 of every file', () => {
    const sha = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
    const fakePins = { revision: 'a'.repeat(40), sha256: { 'model_optimized.onnx': sha('the model'), 'tokenizer.json': sha('the tokenizer'), 'tokenizer_config.json': sha('the config') } };
    const bodies: Record<string, string> = { 'model_optimized.onnx': 'the model', 'tokenizer.json': 'the tokenizer', 'tokenizer_config.json': 'the config' };
    const serve = (override: Record<string, string> = {}, asked: string[] = []) => async (url: string) => {
        asked.push(url);
        return new Response({ ...bodies, ...override }[decodeURIComponent(url.split('/').pop()!)]);
    };

    it('the recommended model has its commit and one SHA-256 per file; a model of the owner has none', () => {
        const pins = RECOMMENDED_LOCAL_MODEL.pins;
        expect(pins.revision).toMatch(/^[0-9a-f]{40}$/);
        expect(Object.keys(pins.sha256).sort()).toEqual(['model_optimized.onnx', 'tokenizer.json', 'tokenizer_config.json']);
        for (const hash of Object.values(pins.sha256)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
        expect(pinsOf(localSettings(path.join(TMP, 'pins')))).toBe(pins);
        expect(pinsOf({ ...localSettings(path.join(TMP, 'pins')), MODEL: 'someone/else' })).toBeNull();
        expect(huggingFaceFileUrl('a/b', 'c.json', pins.revision)).toBe(`https://huggingface.co/a/b/resolve/${pins.revision}/c.json`);
    });

    it('asks for the pinned commit and keeps a file only when its SHA-256 is the pinned one', async () => {
        const folder = path.join(TMP, 'pinned-ok');
        const asked: string[] = [];
        const lines: string[] = [];
        const downloaded = await downloadLocalModel(localSettings(folder), { fetch: serve({}, asked), log: line => lines.push(line), pins: fakePins });
        expect(downloaded).toEqual(['model_optimized.onnx', 'tokenizer.json', 'tokenizer_config.json']);
        expect(asked.every(url => url.includes(`/resolve/${fakePins.revision}/`))).toBe(true);
        expect(lines).toEqual(['model_optimized.onnx: downloaded (SHA-256 verified)', 'tokenizer.json: downloaded (SHA-256 verified)', 'tokenizer_config.json: downloaded (SHA-256 verified)']);
        expect(await sha256OfFile(path.join(folder, 'tokenizer.json'))).toBe(fakePins.sha256['tokenizer.json']);
    });

    it('a fake file (another content than the pinned one) is deleted and the download fails', async () => {
        const folder = path.join(TMP, 'pinned-fake');
        await expect(downloadLocalModel(localSettings(folder), { fetch: serve({ 'tokenizer.json': 'a different file' }), log: () => undefined, pins: fakePins }))
            .rejects.toThrow(/tokenizer\.json does not match its pinned SHA-256/);
        expect(fs.existsSync(path.join(folder, 'tokenizer.json'))).toBe(false);
        expect(fs.existsSync(path.join(folder, 'tokenizer.json.part'))).toBe(false);
        // The file before it, which did match, stays
        expect(fs.existsSync(path.join(folder, 'model_optimized.onnx'))).toBe(true);
    });

    it('a file that has no pinned hash is refused, and a model without pins says it is not verified', async () => {
        const folder = path.join(TMP, 'pinned-missing-hash');
        await expect(downloadLocalModel(localSettings(folder), { fetch: serve(), log: () => undefined, pins: { revision: fakePins.revision, sha256: { 'model_optimized.onnx': fakePins.sha256['model_optimized.onnx'] } } }))
            .rejects.toThrow(/tokenizer\.json has no pinned SHA-256/);
        expect(fs.existsSync(path.join(folder, 'tokenizer.json'))).toBe(false);

        const lines: string[] = [];
        await downloadLocalModel(localSettings(path.join(TMP, 'unpinned')), { fetch: serve(), log: line => lines.push(line), pins: null });
        expect(lines[0]).toBe(UNPINNED_WARNING);
    });
});
describe('the factory, the sources and the progress', () => {
    afterEach(() => useEmbedder(null));

    it('makes the embedder of each provider, refuses an unknown one, and keeps the local one until EMBEDDINGS changes', () => {
        const settings = normalizeEmbeddingsConfig({ FAKE_DIMENSIONS: 32 });
        expect(createEmbedder({ ...settings, PROVIDER: 'fake' })).toEqual(expect.objectContaining({ modelKey: 'fake:hashing-32' }));
        expect(createEmbedder({ ...settings, PROVIDER: 'local' })).toBeInstanceOf(LocalOnnxEmbedder);
        expect(createEmbedder({ ...settings, PROVIDER: 'ai' })).toBeInstanceOf(AIEmbedder);
        expect(() => createEmbedder({ ...settings, PROVIDER: 'cloud' as any })).toThrow('EMBEDDINGS.PROVIDER "cloud" is not one of local, ai, fake');

        // The tests run with the fake provider (test/support/testEnv.ts)
        expect(config.EMBEDDINGS.PROVIDER).toBe('fake');
        const first = activeEmbedder();
        expect(activeEmbedder()).toBe(first);
        const original = config.EMBEDDINGS.FAKE_DIMENSIONS;
        config.EMBEDDINGS.FAKE_DIMENSIONS = 64;
        try {
            expect(activeEmbedder()).not.toBe(first);
            expect(activeEmbedder().modelKey).toBe('fake:hashing-64');
        } finally {
            config.EMBEDDINGS.FAKE_DIMENSIONS = original;
        }
        // The provider "ai" is rebuilt every time (the AI layer keeps its own clients)
        config.EMBEDDINGS.PROVIDER = 'ai';
        try {
            expect(activeEmbedder()).toBeInstanceOf(AIEmbedder);
            expect(activeEmbedder()).not.toBe(activeEmbedder());
        } finally {
            config.EMBEDDINGS.PROVIDER = 'fake';
        }
        const custom = new FakeEmbedder(4);
        useEmbedder(custom);
        expect(activeEmbedder()).toBe(custom);
        const { embeddings } = config.MODULES;
        config.MODULES.embeddings = false;
        try {
            expect(isEmbeddingsActive()).toBe(false);
        } finally {
            config.MODULES.embeddings = embeddings;
        }
    });

    it('registers the sources in the order of their names and refuses a bad name', () => {
        const source = (name: string) => ({ name, count: async () => 0, page: async () => [] });
        registerEmbeddingSource(source('zeta_items'));
        registerEmbeddingSource(source('alpha_items'));
        try {
            const names = embeddingSources().map(item => item.name);
            expect(names.indexOf('alpha_items')).toBeLessThan(names.indexOf('zeta_items'));
            expect(() => registerEmbeddingSource(source('Bad Name'))).toThrow('lowercase letters, digits and "_"');
            expect(() => registerEmbeddingSource(null as any)).toThrow('An embedding source needs a name');
            expect(() => registerEmbeddingSource({} as any)).toThrow('An embedding source needs a name');
        } finally {
            unregisterEmbeddingSource('zeta_items');
            unregisterEmbeddingSource('alpha_items');
        }
    });

    it('says the progress of a model: an active one is 100, else the part done of the total', () => {
        const row = (fields: Partial<EmbeddingModel>) => Object.assign(new EmbeddingModel(), { status: 'indexing', total: 0, done: 0, ...fields });
        expect(progressOf(null)).toBe(0);
        expect(progressOf(row({ status: 'active' }))).toBe(100);
        expect(progressOf(row({ total: 0 }))).toBe(0);
        expect(progressOf(row({ total: 3, done: 1 }))).toBe(33);
        expect(progressOf(row({ total: 2, done: 5 }))).toBe(100);
        expect(embeddingModelToResponse(row({ id: 1, model: 'fake:hashing-8', provider: 'fake', total: 4, done: 2 })))
            .toEqual(expect.objectContaining({ id: 1, model: 'fake:hashing-8', percent: 50, status: 'indexing' }));
    });
});

describe('the module embeddings, its admin errors and the old table of the vector module', () => {
    it('its job and its subscriber only look for a new model (nothing while the module is off), and only for the keys that can change it', async () => {
        expect(embeddingsModule.dependsOn).toEqual(['vector', 'queue']);
        // The index of the application is a stand-in here (the real one opens its repositories)
        const syncActiveModel = jest.fn(async () => null);
        const spy = jest.spyOn(indexModule, 'embeddingIndex').mockReturnValue({ syncActiveModel } as any);
        const handlers: Array<(event: any) => Promise<void>> = [];
        embeddingsModule.subscribers!({ on: (_name: string, handler: any) => { handlers.push(handler); }, onDurable: () => undefined, off: () => undefined } as any);
        try {
            expect(await embeddingsModule.jobs![0].handler()).toBeNull();
            expect(syncActiveModel).toHaveBeenCalledTimes(1);
            syncActiveModel.mockClear();
            await handlers[0]({ changed: ['EMAIL.HOST'] });
            expect(syncActiveModel).not.toHaveBeenCalled();
            await handlers[0]({ changed: ['EMBEDDINGS.LOCAL.MODEL'] });
            await handlers[0]({ changed: ['MODULES.embeddings'] });
            expect(syncActiveModel).toHaveBeenCalledTimes(2);
        } finally {
            spy.mockRestore();
        }
    });

    it('the admin answers 503 with the reason when the model or its packages are missing, and a general error otherwise', async () => {
        const answer = async (error: unknown) => {
            const res = fakeResponse();
            res.locals.httpExec = new HttpAction(res);
            const reqHandler: any = { getResponse: () => res, getMethod: () => 'embeddingsTest' };
            const controller = { httpExec: (handler: any) => handler.getResponse().locals.httpExec, getControllerName: () => 'EMBEDDINGS_CONTROLLER' };
            await (EmbeddingsController.prototype as any).answerError.call(controller, reqHandler, error);
            return res;
        };
        const missing = await answer(new EmbeddingsError('MODEL_MISSING', 'The local embedding model is not in models/x'));
        expect(missing.statusCode).toBe(503);
        expect(missing.body.info).toContain('models/x');
        expect((await answer(new Error('boom'))).statusCode).toBe(500);
    });

    it('the rows of a user in ai_chunks (the first RAG) are still exported and erased', async () => {
        const queries: Array<[string, unknown[]]> = [];
        const manager: any = { query: async (sql: string, params: unknown[]) => { queries.push([sql, params]); return [{ source: 'old.md' }]; } };
        expect(await vectorPrivacyHandler.export!({ userId: 'u1', manager })).toEqual({ legacy_rag_chunks: [{ source: 'old.md' }] });
        await vectorPrivacyHandler.erase!({ userId: 'u1', manager, anonymousId: 'x', afterCommit: () => undefined } as any);
        expect(queries.map(([sql]) => sql)).toEqual([
            'SELECT collection, source, chunk_index, content, created_date FROM ai_chunks WHERE user_id = ? ORDER BY id',
            'DELETE FROM ai_chunks WHERE user_id = ?',
        ]);
        expect(queries.every(([, params]) => JSON.stringify(params) === '["u1"]')).toBe(true);
    });
});
