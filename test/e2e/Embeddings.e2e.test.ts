import request from 'supertest';
import { Express } from 'express';
import { In, Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { eventBus } from '@TenshiJS/events/EventBus';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Job } from '@TenshiJS/entity/Job';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { EmbeddingVector } from '@TenshiJS/entity/EmbeddingVector';
import { EmbeddingModel } from '@TenshiJS/entity/EmbeddingModel';
import { AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { RAG_INGEST_JOB } from '@TenshiJS/ai/rag/RagService';
import { EMBEDDINGS_REINDEX_JOB } from '@TenshiJS/embeddings/EmbeddingIndex';
import { useEmbedder } from '@TenshiJS/embeddings/EmbedderFactory';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { unregisterEmbeddingSource } from '@TenshiJS/embeddings/EmbeddingSources';
import { AI_MESSAGE_SOURCE, registerConversationEmbeddingSource } from '@TenshiJS/ai/search/ConversationIndex';

/*
    The module embeddings end to end, with the provider "ai" (the AI layer with its fake provider: no
    network): the start warns that the texts leave the server and spend tokens, every embedding is
    accounted in ai_usage, the documents of the RAG are found by vectors and keywords (hybrid), the
    admin follows the re-indexing (GET /embeddings/status) and starts another one, and a hot change of
    the provider re-indexes by the queue. It removes only the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: the vectors (MariaDB 11.7+) and the embeddings of the AI layer
config.MODULES.vector = true;
config.MODULES.embeddings = true;
config.EMBEDDINGS.PROVIDER = 'ai';
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
// The fake AI provider of the tests, with an embedding model of this run (the table of the models is shared)
const AI_MODEL = `ai:fake/${run}-embed`;
const FAKE_MODEL = 'fake:hashing-384';

describeWithDb('e2e: the embeddings (provider "ai" with its warning, hybrid search, status and re-indexing)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const warnings: string[] = [];

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        jest.spyOn(console, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)); });
        resetAI();
        useEmbedder(null);
        AIProviderFactory.useProvider(new FakeProvider({ dimensions: 64, embeddingModel: `${run}-embed` }));
        app = await createApp();
        // 3.1.13: the messages of the chat are a source too (test/e2e/AISearch.e2e.test.ts); this test counts only the RAG
        // (after the start: the module ai registers it when it loads)
        unregisterEmbeddingSource(AI_MESSAGE_SOURCE);
        const ds = await Database.getInstance();
        for (const [who, role] of [['ana', config.ROLES.CLIENT_ROLE], ['boss', config.ROLES.ADMIN_ROLE]]) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const documents = await ds.getRepository(RagDocument).find({ where: { user_id: In(userIds) } });
        for (const document of documents) await ds.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${document.id}:%`) });
        if (documents.length > 0) {
            await ds.getRepository(RagChunk).delete({ document_id: In(documents.map(document => document.id)) });
            await ds.getRepository(RagDocument).delete({ id: In(documents.map(document => document.id)) });
        }
        await ds.getRepository(EmbeddingVector).delete({ scope_key: Like(`${run}-%`) });
        for (const id of userIds) await ds.getRepository(EmbeddingVector).delete({ scope_key: Like(`${id}/%`) });
        const models = await ds.getRepository(EmbeddingModel).find({ where: { model: In([AI_MODEL, FAKE_MODEL]) } });
        for (const model of models) await ds.getRepository(Job).delete({ idempotency_key: Like(`${EMBEDDINGS_REINDEX_JOB}:${model.id}:%`) });
        if (models.length > 0) await ds.getRepository(EmbeddingModel).delete({ id: In(models.map(model => model.id)) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.EMBEDDINGS.PROVIDER = 'fake';
        config.MODULES.embeddings = false;
        config.MODULES.vector = false;
        useEmbedder(null);
        registerConversationEmbeddingSource();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the start warns that the provider "ai" sends the texts out and spends tokens', () => {
        expect(warnings.some(line => line.startsWith('Embeddings: EMBEDDINGS.PROVIDER is "ai": every text of the RAG and of the semantic matcher is SENT')
            && line.includes('SPENDS tokens and AI credits'))).toBe(true);
    });

    it('documents are embedded through the AI layer (accounted in ai_usage) and found by vectors and keywords', async () => {
        for (const [source, text] of [
            ['refunds.md', 'Refund policy. You can ask for a refund within 30 days of the purchase.'],
            ['office.md', 'Office hours. The office opens Monday to Friday from 9 to 17.'],
        ]) {
            expect((await api().post('/rag/documents').set(as('ana')).send({ source, text })).status).toBe(200);
        }
        await worker.runUntilIdle();
        const ds = await Database.getInstance();
        const vectors = await ds.getRepository(EmbeddingVector).find({ where: { scope_key: `${ids.ana}/default` } });
        expect(vectors).toHaveLength(2);
        expect(vectors.every(vector => vector.model === AI_MODEL && vector.dimensions === 64)).toBe(true);
        expect(await ds.getRepository(AiUsage).count({ where: { user_id: ids.ana, purpose: 'rag:ingest', operation: 'embed' } })).toBe(2);

        const search = await api().post('/rag/search').set(as('ana')).send({ query: 'refund within 30 days' });
        expect(search.status).toBe(200);
        expect(search.body.data.mode).toBe('hybrid');
        expect(search.body.data.hits[0]).toEqual(expect.objectContaining({ source: 'refunds.md', matched_by: ['vectors', 'keywords'] }));
        // The query was embedded too (the AI layer accounts it)
        expect(await ds.getRepository(AiUsage).count({ where: { user_id: ids.ana, purpose: 'rag:search' } })).toBe(1);
    });

    it('the admin sees the model, that the texts leave the server, and the progress; a client cannot', async () => {
        expect((await api().get('/embeddings/status').set(as('ana'))).status).toBe(403);
        const first = await api().get('/embeddings/status').set(as('boss'));
        expect(first.status).toBe(200);
        expect(first.body.data).toEqual(expect.objectContaining({ provider: 'ai', model: AI_MODEL, sends_text_outside: true }));
        expect(first.body.data.warning).toContain('SENT to the AI provider');
        // The first read noticed the model: its re-indexing is queued
        expect(first.body.data.reindex).toEqual(expect.objectContaining({ model: AI_MODEL, status: 'indexing', percent: 0 }));
        expect((await api().post('/embeddings/reindex').set(as('boss'))).status).toBe(409);

        await worker.runUntilIdle();
        const done = await api().get('/embeddings/status').set(as('boss'));
        expect(done.body.data).toEqual(expect.objectContaining({ percent: 100, vectors: 2 }));
        expect(done.body.data.reindex).toEqual(expect.objectContaining({ status: 'active', dimensions: 64 }));

        const again = await api().post('/embeddings/reindex').set(as('boss'));
        expect(again.status).toBe(200);
        expect(again.body.data).toEqual(expect.objectContaining({ model: AI_MODEL, status: 'indexing', percent: 0 }));
        await worker.runUntilIdle();
        const ds = await Database.getInstance();
        expect(await ds.getRepository(AuditLog).count({ where: { action: 'embeddings.reindex_started', entity_id: String(again.body.data.id) } })).toBe(1);
        expect((await api().post('/embeddings/reindex').set(as('ana'))).status).toBe(403);
    });

    it('a hot change of the provider re-indexes by the queue, and the searches use only the new vectors', async () => {
        config.EMBEDDINGS.PROVIDER = 'fake';
        // What the hot reload publishes after it applied a new file
        await eventBus.publish('config.changed', { file: 'tenshi-config.json', changed: ['EMBEDDINGS.PROVIDER'], needRestart: [] });
        const status = (await api().get('/embeddings/status').set(as('boss'))).body.data;
        expect(status).toEqual(expect.objectContaining({ provider: 'fake', model: FAKE_MODEL, sends_text_outside: false, warning: null }));
        expect(status.reindex.status).toBe('indexing');
        expect(status.models.find((model: any) => model.model === AI_MODEL).status).toBe('superseded');
        // Meanwhile the vectors of the old model are not read: the keywords still answer
        const meanwhile = await api().post('/rag/search').set(as('ana')).send({ query: 'refund within 30 days' });
        expect(meanwhile.body.data.hits[0]).toEqual(expect.objectContaining({ source: 'refunds.md', matched_by: ['keywords'] }));

        await worker.runUntilIdle();
        const ds = await Database.getInstance();
        const vectors = await ds.getRepository(EmbeddingVector).find({ where: { scope_key: `${ids.ana}/default` } });
        expect(vectors.map(vector => [vector.model, vector.dimensions])).toEqual([[FAKE_MODEL, 384], [FAKE_MODEL, 384]]);
        const after = await api().post('/rag/search').set(as('ana')).send({ query: 'refund within 30 days' });
        expect(after.body.data.hits[0].matched_by).toEqual(['vectors', 'keywords']);
    });

    it('turned off, its routes answer 404 and the RAG goes back to keywords (the vectors stay)', async () => {
        config.MODULES.embeddings = false;
        try {
            const off = await api().get('/embeddings/status').set(as('boss'));
            expect(off.status).toBe(404);
            expect(off.body.info).toContain('MODULES.embeddings');
            expect((await api().post('/rag/search').set(as('ana')).send({ query: 'refund' })).body.data.mode).toBe('keywords');
            const ds = await Database.getInstance();
            expect(await ds.getRepository(EmbeddingVector).count({ where: { scope_key: `${ids.ana}/default` } })).toBe(2);
        } finally {
            config.MODULES.embeddings = true;
        }
    });
});
