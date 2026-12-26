import { DataSource, In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { schemaDiff } from '@TenshiJS/persistance/Setup';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { AiUsage } from '@TenshiJS/ai/entities';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { RAG_INGEST_JOB, RagService, registerRagIngestJob } from '@TenshiJS/ai/rag/RagService';
import { RAG_CHUNK_SOURCE, ragChunkSource, RagDocumentRepository } from '@TenshiJS/ai/rag/RagRepository';
import { ragFulltextHealth, rebuildRagFulltext } from '@TenshiJS/ai/rag/RagMaintenance';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { RagDocumentVersion } from '@TenshiJS/entity/RagDocumentVersion';
import { realignRagSpacesWith } from '@TenshiJS/ai/rag/RagScopeKeys';
import { documentKeyOf } from '@TenshiJS/ai/rag/RagSpace';
import { EmbeddingVector } from '@TenshiJS/entity/EmbeddingVector';
import { EmbeddingModel } from '@TenshiJS/entity/EmbeddingModel';
import { Job } from '@TenshiJS/entity/Job';
import { FakeEmbedder } from '@TenshiJS/embeddings/FakeEmbedder';
import { useEmbedder } from '@TenshiJS/embeddings/EmbedderFactory';
import { EMBEDDINGS_REINDEX_JOB, EmbeddingIndex } from '@TenshiJS/embeddings/EmbeddingIndex';
import { EmbeddingVectorRepository } from '@TenshiJS/embeddings/EmbeddingVectorRepository';
import { registerEmbeddingSource, unregisterEmbeddingSource } from '@TenshiJS/embeddings/EmbeddingSources';
import { IEmbedder } from '@TenshiJS/embeddings/EmbeddingTypes';
import { SemanticMatcher } from '@TenshiJS/matching/SemanticMatcher';
import { jobQueue } from '@TenshiJS/queue/JobQueue';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant, TenantRequiredError } from '@TenshiJS/tenancy/TenantContext';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId, onMySql } from '../support/testEnv';
import { MappedEmbedder } from '../support/embeddingFixtures';

/*
    The RAG and the embeddings on the MariaDB test database (11.7+: the vector functions): the keyword
    search of the FULLTEXT index without embeddings, the ingestion by the queue (and a new text indexed
    again), the hybrid search with its Reciprocal Rank Fusion in a case built by hand, the re-indexing
    when the model changes (two dimensions never mix), the citations of an answer and the organizations
    (A never reaches the chunks of B). It removes only the rows of this run.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const context = { purpose: 'rag:test', userId: `${run}-alice` };
const alice = { space: `${run}-alice`, collection: 'manuals' };
const bob = { space: `${run}-bob`, collection: 'manuals' };

/** A fake embedder whose model key belongs to this run (the table of the models is shared by every run). */
function runEmbedder(dimensions: number): IEmbedder {
    return Object.assign(new FakeEmbedder(dimensions), { modelKey: `fake:${run}-${dimensions}` });
}

describeWithDb('RAG and embeddings: keywords, the queue, hybrid with RRF, re-indexing and organizations', () => {
    let dataSource: DataSource;
    const original = { vector: config.MODULES.vector, embeddings: config.MODULES.embeddings };
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    const rag = new RagService();
    const index = new EmbeddingIndex();
    const vectors = new EmbeddingVectorRepository();
    const models = new Set<string>();

    /** Ingests [text] for [scope] and runs the job the ingestion queued. */
    async function ingest(scope: typeof alice, source: string, text: string) {
        const result = await rag.ingest({ scope, source, text });
        await worker.runUntilIdle();
        return result;
    }
    const documentOf = async (id: number) => dataSource.getRepository(RagDocument).findOneByOrFail({ id });
    const chunksOf = async (documentId: number) => dataSource.getRepository(RagChunk).find({ where: { document_id: documentId }, order: { id: 'ASC' } });
    const use = (embedder: IEmbedder | null) => {
        if (embedder !== null) models.add(embedder.modelKey);
        useEmbedder(embedder);
    };

    beforeAll(async () => {
        // The vectors are a module of their own (MariaDB 11.7+): its tables come from its migration now
        config.MODULES.vector = true;
        config.MODULES.embeddings = true;
        dataSource = await Database.getInstance(applicationEntities(config));
        // The worker of the tests runs the jobs of these two modules (no app: the modules did not register them)
        registerRagIngestJob(jobQueue);
        jobQueue.register(EMBEDDINGS_REINDEX_JOB, (payload: any, job) => index.runReindex(payload, job), { queue: 'embeddings' });
        registerEmbeddingSource(ragChunkSource());
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({
            handler: (request) => (request.system?.includes('numbered sources') ? 'Refunds are accepted within 30 days [1]. See also [7].' : null),
        }));
    });

    afterAll(async () => {
        useEmbedder(null);
        resetAI();
        if (dataSource?.isInitialized) {
            // 3.1.8: the sources of an organization may have no person (space "org:<id>")
            const documents = await dataSource.getRepository(RagDocument).find({
                where: [{ user_id: Like(`${run}-%`) }, { space: Like(`${run}-%`) }, { space: Like(`org:${run}-%`) }],
            });
            const ids = documents.map(document => document.id);
            if (ids.length > 0) {
                await dataSource.getRepository(RagChunk).delete({ document_id: In(ids) });
                await dataSource.getRepository(RagDocumentVersion).delete({ document_id: In(ids) });
                await dataSource.getRepository(RagDocument).delete({ id: In(ids) });
                for (const id of ids) await dataSource.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${id}:%`) });
            }
            await dataSource.getRepository(EmbeddingVector).delete({ scope_key: Like(`${run}-%`) });
            await dataSource.getRepository(EmbeddingVector).delete({ scope_key: Like(`org:${run}-%`) });
            const rows = await dataSource.getRepository(EmbeddingModel).find({ where: { model: In([...models]) } });
            for (const row of rows) await dataSource.getRepository(Job).delete({ idempotency_key: Like(`${EMBEDDINGS_REINDEX_JOB}:${row.id}:%`) });
            if (rows.length > 0) await dataSource.getRepository(EmbeddingModel).delete({ id: In(rows.map(row => row.id)) });
            await dataSource.getRepository(AiUsage).delete({ user_id: Like(`${run}-%`) });
        }
        config.MODULES.vector = original.vector;
        config.MODULES.embeddings = original.embeddings;
        await Database.closeConnection();
    });

    it('creates the tables of the RAG and of the embeddings through their migrations, and they match the entities', async () => {
        const tables = (await dataSource.query("SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() " +
            "AND TABLE_NAME IN ('rag_documents', 'rag_chunks', 'embedding_vectors', 'embedding_models')")).map((row: any) => row.name).sort();
        expect(tables).toEqual(['embedding_models', 'embedding_vectors', 'rag_chunks', 'rag_documents']);
        const fulltext = await dataSource.query("SELECT INDEX_NAME AS name FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() " +
            "AND TABLE_NAME = 'rag_chunks' AND INDEX_TYPE = 'FULLTEXT'");
        if (onMySql()) expect(fulltext).toEqual([{ name: 'FT_rag_chunks_content' }]);
        expect((await schemaDiff(dataSource)).up).toEqual([]);
    });

    // The other engines search the words without this index: there is nothing to rebuild
    (onMySql() ? it : it.skip)('rag rebuild-fulltext: rebuilds the FULLTEXT index, loses no row, and the search by words still finds the chunks', async () => {
        config.MODULES.embeddings = false;
        try {
            await ingest(alice, 'rebuild-source', 'Rebuild words. The zebrafruit appears only in this text.');
            const before = await rag.search(alice, 'zebrafruit', 3, context);
            expect(before.hits.map(hit => hit.source)).toEqual(['rebuild-source']);

            const result = await rebuildRagFulltext();

            expect(result.table).toBe('rag_chunks');
            expect(result.rowsBefore).toBeGreaterThan(0);
            expect(result.rowsAfter).toBe(result.rowsBefore);
            expect(result.messages.some(line => /^status: OK$/i.test(line))).toBe(true);
            const after = await rag.search(alice, 'zebrafruit', 3, context);
            expect(after.hits.map(hit => hit.source)).toEqual(['rebuild-source']);
            // The check looks for each of the newest chunks by its own word: with a good index it raises no false alarm
            expect((await ragFulltextHealth(dataSource)).status).toBe('ok');
        } finally {
            config.MODULES.embeddings = true;
        }
    });

    (onMySql() ? it : it.skip)('rag rebuild-fulltext: an error of the database, or a changed row count, is an error that says so', async () => {
        const fake = (answers: Array<Array<Record<string, unknown>>>) => {
            const queue = [...answers];
            return { getMetadata: () => ({ tableName: 'rag_chunks' }), query: async () => queue.shift() } as any;
        };
        const spy = jest.spyOn(Database, 'getInstance');
        try {
            // The first answer is the one of the check that the table exists
            spy.mockResolvedValueOnce(fake([[{ total: 1 }], [{ total: 3 }], [{ Msg_type: 'error', Msg_text: 'disk full' }]]));
            await expect(rebuildRagFulltext()).rejects.toThrow('OPTIMIZE TABLE rag_chunks failed: disk full');
            spy.mockResolvedValueOnce(fake([[{ total: 1 }], [{ total: 3 }], [{ Msg_type: 'status', Msg_text: 'OK' }], [{ total: 2 }]]));
            await expect(rebuildRagFulltext()).rejects.toThrow('rag_chunks had 3 rows and now has 2');
            spy.mockResolvedValueOnce(fake([[{ total: 0 }]]));
            await expect(rebuildRagFulltext()).rejects.toThrow('module ai was never installed');
        } finally {
            spy.mockRestore();
        }
    });
    it('without embeddings: ingests by the queue, searches by keywords (FULLTEXT) in the scope, and answers with checked citations', async () => {
        config.MODULES.embeddings = false;
        try {
            const refunds = 'Refund policy. Customers ask for a refund within 30 days of the purchase.';
            const queued = await rag.ingest({ scope: alice, source: 'refunds', text: refunds });
            expect(queued.changed).toBe(true);
            expect(queued.document).toEqual(expect.objectContaining({ status: 'queued', revision: 1, char_count: refunds.length }));
            // The ingestion is a job of the queue: nothing is indexed until a worker runs it
            const job = await dataSource.getRepository(Job).findOneByOrFail({ idempotency_key: `${RAG_INGEST_JOB}:${queued.document.id}:1` });
            expect(job).toEqual(expect.objectContaining({ type: RAG_INGEST_JOB, queue: 'rag', status: 'pending' }));
            expect(await chunksOf(queued.document.id)).toEqual([]);
            await worker.runUntilIdle();
            expect(await documentOf(queued.document.id)).toEqual(expect.objectContaining({ status: 'indexed', chunk_count: 1 }));

            await ingest(alice, 'shipping', 'Shipping. Orders ship in 2 business days with the courier code ZX9000.');
            await ingest(alice, 'office', 'Office hours. The office opens Monday to Friday from 9 to 17.');
            await ingest(bob, 'refunds-of-bob', 'Refund secrets of bob: a refund takes 90 days for bob only.');

            const found = await rag.search(alice, 'How many days for a refund?', 3, context);
            expect(found.mode).toBe('keywords');
            expect(found.hits[0]).toEqual(expect.objectContaining({ source: 'refunds', matchedBy: ['keywords'] }));
            expect(found.hits.every(hit => !hit.source.includes('bob'))).toBe(true);
            expect((await rag.search(alice, 'courier zx9000', 3, context)).hits.map(hit => hit.source)).toEqual(['shipping']);
            expect((await rag.search(bob, 'refund', 3, context)).hits.map(hit => hit.source)).toEqual(['refunds-of-bob']);
            // The singular finds the plural, and the plural the singular: "customer" is in "Customers", "offices" in "Office"
            expect((await rag.search(alice, 'customer offices', 3, context)).hits.map(hit => hit.source).sort()).toEqual(['office', 'refunds']);
            // No search terms (only stopwords and short words): nothing, without a query
            expect((await rag.search(alice, 'the and of', 3, context)).hits).toEqual([]);

            const answer = await rag.ask(alice, 'How many days do I have to ask for a refund?', context);
            expect(answer.grounded).toBe(true);
            expect(answer.answer).toBe('Refunds are accepted within 30 days [1]. See also [7].');
            // [7] does not exist: only the real citation is kept, with its document and an excerpt
            expect(answer.citations).toEqual([expect.objectContaining({ n: 1, source: 'refunds', documentId: queued.document.id, chunkIndex: 0 })]);
            expect(answer.citations[0].excerpt).toContain('Refund policy');
            const nothing = await rag.ask(alice, 'parking lot', context);
            expect(nothing).toEqual(expect.objectContaining({ answer: 'I could not find anything about that in the documents.', grounded: false, hits: [], model: '' }));
        } finally {
            config.MODULES.embeddings = true;
        }
    });

    it('the same text does nothing, a new text is a new revision indexed again, an old job does nothing, and a deleted document leaves the searches', async () => {
        use(runEmbedder(64));
        const first = await ingest(alice, 'policy', 'Returns. A refund needs the receipt.');
        const [oldChunk] = await chunksOf(first.document.id);
        expect(await vectors.missing(RAG_CHUNK_SOURCE, `fake:${run}-64`, [String(oldChunk.id)])).toEqual([]);

        const again = await rag.ingest({ scope: alice, source: 'policy', text: 'Returns. A refund needs the receipt.' });
        expect(again).toEqual({ document: expect.objectContaining({ id: first.document.id, revision: 1 }), changed: false });

        const longText = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} explains the refund steps in detail number ${i}.`).join('\n\n');
        const second = await ingest(alice, 'policy', longText);
        expect(second.document).toEqual(expect.objectContaining({ id: first.document.id, revision: 2 }));
        const chunks = await chunksOf(first.document.id);
        expect(chunks.length).toBeGreaterThan(1);
        expect(chunks.some(chunk => chunk.id === oldChunk.id)).toBe(false);
        // The vectors of the old chunk went with it
        expect(await dataSource.getRepository(EmbeddingVector).count({ where: { source: RAG_CHUNK_SOURCE, source_id: String(oldChunk.id) } })).toBe(0);
        expect(await dataSource.getRepository(EmbeddingVector).count({ where: { source: RAG_CHUNK_SOURCE, source_id: In(chunks.map(chunk => String(chunk.id))) } }))
            .toBe(chunks.length);

        // A job of revision 1 that arrives late changes nothing
        await rag.runIngest({ documentId: first.document.id, revision: 1, tenantId: null });
        expect((await chunksOf(first.document.id)).map(chunk => chunk.id)).toEqual(chunks.map(chunk => chunk.id));

        const removed = await rag.remove(alice.space, first.document.id);
        expect(removed.id).toBe(first.document.id);
        const deleted = await documentOf(first.document.id);
        expect(Boolean(deleted.is_deleted)).toBe(true);
        expect(deleted.chunk_count).toBe(0);
        // "It cannot be undone": its text does not stay behind
        expect(deleted.content).toBe('');
        expect(await chunksOf(first.document.id)).toEqual([]);
        await expect(rag.remove(bob.space, first.document.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        await expect(rag.get(alice.space, first.document.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        // Ingested again after the delete: the same row comes back
        const back = await ingest(alice, 'policy', 'Returns. A refund needs the receipt.');
        expect(back.document).toEqual(expect.objectContaining({ id: first.document.id, revision: 3, is_deleted: false }));
    });

    it('a failed indexing waits for the next attempt, and after the last one the document says why', async () => {
        const failing: IEmbedder = { provider: 'fake', modelKey: `fake:${run}-failing`, sendsTextOutside: false, embed: async () => { throw new Error('the model is down'); } };
        use(failing);
        const queued = await rag.ingest({ scope: alice, source: 'fragile', text: 'Fragile text about warranty claims.' });
        const payload = { documentId: queued.document.id, revision: 1, tenantId: null };
        await expect(rag.runIngest(payload, { isLastAttempt: false })).rejects.toThrow('the model is down');
        expect(await documentOf(queued.document.id)).toEqual(expect.objectContaining({ status: 'queued' }));
        await expect(rag.runIngest(payload, { isLastAttempt: true })).rejects.toThrow('the model is down');
        expect(await documentOf(queued.document.id)).toEqual(expect.objectContaining({ status: 'failed', error_message: 'the model is down' }));
        // The same text again after a failure is queued again (revision 2)
        use(runEmbedder(64));
        const retried = await ingest(alice, 'fragile', 'Fragile text about warranty claims.');
        expect(retried).toEqual(expect.objectContaining({ changed: true, document: expect.objectContaining({ revision: 2 }) }));
        expect(await documentOf(queued.document.id)).toEqual(expect.objectContaining({ status: 'indexed' }));
        await dataSource.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${queued.document.id}:%`) });
    });

    it('hybrid: the vectors and the keywords merged with Reciprocal Rank Fusion, in the order a case built by hand expects', async () => {
        const scope = { space: `${run}-carol`, collection: 'zoo' };
        const texts = {
            A: 'zebra lion zebra lion',
            B: 'lion',
            C: 'unrelated savanna notes',
        };
        // The vectors, chosen: B is the nearest to the query, then C, then A (the keywords say A, then B)
        const embedder = new MappedEmbedder(`mapped:${run}`, {
            'zebra lion': [1, 0, 0], [texts.B]: [1, 0, 0], [texts.C]: [0.8, 0.6, 0], [texts.A]: [0.1, 0.995, 0],
        }, [0, 0, 1]);
        use(embedder);
        const ids: Record<string, number> = {};
        for (const [name, text] of Object.entries(texts)) ids[name] = (await ingest(scope, name, text)).document.id;
        for (const [i, text] of ['office hours monday friday', 'weekly menu pasta salad', 'parking rules for visitors', 'holiday calendar dates'].entries()) {
            await ingest(scope, `distractor-${i}`, text);
        }

        const hybrid = await rag.search(scope, 'zebra lion', 3, context);
        expect(hybrid.mode).toBe('hybrid');
        // RRF, k = 60: B = 1/61 (vectors 1st) + 1/62 (keywords 2nd); A = 1/63 (vectors 3rd) + 1/61 (keywords 1st); C = 1/62 (vectors 2nd)
        expect(hybrid.hits.map(hit => hit.documentId)).toEqual([ids.B, ids.A, ids.C]);
        expect(hybrid.hits[0].score).toBeCloseTo(1 / 61 + 1 / 62, 10);
        expect(hybrid.hits[1].score).toBeCloseTo(1 / 63 + 1 / 61, 10);
        expect(hybrid.hits.map(hit => hit.matchedBy)).toEqual([['vectors', 'keywords'], ['vectors', 'keywords'], ['vectors']]);
        // The question is embedded as a query, the chunks as documents
        expect(embedder.calls.find(call => call.texts[0] === 'zebra lion')?.purpose).toBe('query');

        // The keywords alone order them otherwise
        config.MODULES.embeddings = false;
        try {
            expect((await rag.search(scope, 'zebra lion', 3, context)).hits.map(hit => hit.documentId)).toEqual([ids.A, ids.B]);
        } finally {
            config.MODULES.embeddings = true;
        }
        // AI.RAG.RRF_K is read on every search: with k = 1, B = 1/2 + 1/3 (test/unit/AIRag.test.ts shows a k that changes the order)
        config.AI.RAG.RRF_K = 1;
        try {
            const small = await rag.search(scope, 'zebra lion', 3, context);
            expect(small.hits.map(hit => hit.documentId)).toEqual([ids.B, ids.A, ids.C]);
            expect(small.hits[0].score).toBeCloseTo(1 / 2 + 1 / 3, 10);
        } finally {
            config.AI.RAG.RRF_K = 60;
        }

        // The semantic matcher with the same vectors: covers, partial and missing
        const matcher = new SemanticMatcher({ embedder, thresholds: { covers: 0.9, partial: 0.5 } });
        expect((await matcher.match(['zebra lion'], [texts.B, texts.C, texts.A], context))[0]).toEqual(expect.objectContaining({ verdict: 'covers', evidenceIndex: 0 }));
        expect((await matcher.match(['zebra lion'], [texts.C], context))[0].verdict).toBe('partial');
        expect((await matcher.match(['zebra lion'], [texts.A], context))[0].verdict).toBe('missing');
    });

    it('a new model re-indexes by the queue: the searches use only its vectors meanwhile, and two dimensions never mix', async () => {
        const scope = { space: `${run}-dave`, collection: 'docs' };
        const small = runEmbedder(32);
        use(small);
        for (const [i, text] of ['refund within thirty days', 'shipping takes two days', 'office opens at nine'].entries()) {
            await ingest(scope, `doc-${i}`, text);
        }
        const smallRow = await index.syncActiveModel();
        expect(smallRow).toEqual(expect.objectContaining({ model: small.modelKey, status: 'indexing', generation: 1 }));
        await worker.runUntilIdle();
        expect(await dataSource.getRepository(EmbeddingModel).findOneByOrFail({ id: smallRow!.id })).toEqual(expect.objectContaining({ status: 'active', dimensions: 32 }));
        expect((await rag.search(scope, 'refund thirty', 2, context)).hits[0].matchedBy).toEqual(['vectors', 'keywords']);
        // Once active it stays as it is, and a second re-indexing can start (409 in the route while one runs)
        expect(await index.syncActiveModel()).toEqual(expect.objectContaining({ id: smallRow!.id, status: 'active' }));

        // The model changes (a hot reload of EMBEDDINGS): the old vectors are never read again
        const big = runEmbedder(48);
        use(big);
        const before = await rag.search(scope, 'refund thirty', 2, context);
        expect(before.mode).toBe('hybrid');
        expect(before.hits[0].matchedBy).toEqual(['keywords']);
        const bigRow = await index.syncActiveModel();
        expect(bigRow).toEqual(expect.objectContaining({ model: big.modelKey, status: 'indexing' }));
        expect(await dataSource.getRepository(EmbeddingModel).findOneByOrFail({ id: smallRow!.id })).toEqual(expect.objectContaining({ status: 'superseded' }));
        expect(await index.startReindex()).toBeNull();
        const queuedStatus = await index.status();
        expect(queuedStatus).toEqual(expect.objectContaining({ model: big.modelKey, provider: 'fake', sendsTextOutside: false, percent: 0, vectors: 0 }));

        await worker.runUntilIdle();
        const done = await dataSource.getRepository(EmbeddingModel).findOneByOrFail({ id: bigRow!.id });
        expect(done).toEqual(expect.objectContaining({ status: 'active', dimensions: 48, cursor_source: null }));
        expect(done.done).toBeGreaterThanOrEqual(3);
        expect(done.total).toBeGreaterThanOrEqual(3);
        // Every vector of this run has the new model and its dimensions; none of the old ones is left
        const left = await dataSource.query('SELECT model, dimensions, COUNT(*) AS n FROM embedding_vectors WHERE scope_key LIKE ? GROUP BY model, dimensions', [`${run}-%`]);
        expect(left.map((row: any) => [row.model, Number(row.dimensions)])).toEqual([[big.modelKey, 48]]);
        expect((await rag.search(scope, 'refund thirty', 2, context)).hits[0]).toEqual(expect.objectContaining({ source: 'doc-0', matchedBy: ['vectors', 'keywords'] }));
        expect((await index.status()).percent).toBe(100);

        // A job of an old generation, or of a model that is no longer the active one, does nothing
        await index.runReindex({ modelId: bigRow!.id, generation: 99 });
        await index.runReindex({ modelId: smallRow!.id, generation: smallRow!.generation });
        // A new re-indexing of the active model: a new generation, nothing to embed, active again
        const restarted = await index.startReindex();
        expect(restarted).toEqual(expect.objectContaining({ id: bigRow!.id, status: 'indexing', generation: 2 }));
        await worker.runUntilIdle();
        expect((await index.status()).active).toEqual(expect.objectContaining({ status: 'active', generation: 2 }));

        // Back to the first model: it comes back from "superseded" and is embedded again
        use(small);
        expect(await index.syncActiveModel()).toEqual(expect.objectContaining({ id: smallRow!.id, status: 'indexing', generation: 2 }));
        await worker.runUntilIdle();
        const back = await dataSource.query('SELECT DISTINCT dimensions FROM embedding_vectors WHERE scope_key LIKE ?', [`${run}-%`]);
        expect(back.map((row: any) => Number(row.dimensions))).toEqual([32]);
    });

    it('two processes at the same time: one document for one source, and one row and one job for one new model', async () => {
        use(runEmbedder(32));
        const scope = { space: `${run}-frank`, collection: 'race' };
        const text = 'Concurrent ingestion of the same warranty text.';
        const both = await Promise.all([rag.ingest({ scope, source: 'same', text }), rag.ingest({ scope, source: 'same', text })]);
        expect(both[0].document.id).toBe(both[1].document.id);
        expect(both.filter(result => result.changed)).toHaveLength(1);
        expect(await dataSource.getRepository(RagDocument).count({ where: { user_id: scope.space } })).toBe(1);
        await worker.runUntilIdle();

        // A second request that loses the race for a new document reads the one of the first (a duplicate key, tried again)
        class RacingDocuments extends RagDocumentRepository {
            private raced = false;
            async store(document: RagDocument): Promise<RagDocument> {
                if (!this.raced) {
                    this.raced = true;
                    throw Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' });
                }
                return super.store(document);
            }
        }
        const racing = await new RagService(new RacingDocuments()).ingest({ scope, source: 'raced', text: 'A text stored on the second try.' });
        expect(racing).toEqual(expect.objectContaining({ changed: true, document: expect.objectContaining({ source: 'raced', revision: 1 }) }));
        await worker.runUntilIdle();

        const fresh = runEmbedder(24);
        use(fresh);
        const rows = await Promise.all([index.syncActiveModel(), index.syncActiveModel(), index.syncActiveModel()]);
        expect(new Set(rows.map(row => row!.id)).size).toBe(1);
        expect(await dataSource.getRepository(Job).count({ where: { idempotency_key: Like(`${EMBEDDINGS_REINDEX_JOB}:${rows[0]!.id}:%`) } })).toBe(1);
        await worker.runUntilIdle();
        use(runEmbedder(32));
        await index.syncActiveModel();
        await worker.runUntilIdle();
    });

    it('the small edges: empty lists ask nothing, a model without vectors has no dimensions, an extraction needs the module uploads', async () => {
        expect(await vectors.save([])).toBe(0);
        expect(await vectors.missing(RAG_CHUNK_SOURCE, 'any-model', [])).toEqual([]);
        await expect(vectors.removeItems(RAG_CHUNK_SOURCE, [])).resolves.toBeUndefined();
        expect(await vectors.dimensionsOf(`no-model-${run}`)).toBeNull();
        const uploads = config.MODULES.uploads;
        config.MODULES.uploads = false;
        try {
            await expect(rag.ingestExtraction(alice, alice.space!, 1)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
        } finally {
            config.MODULES.uploads = uploads;
        }
        await expect(rag.ingestExtraction(alice, alice.space!, 2_000_000_000)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        // The semantic matcher uses the embeddings by itself while the module is on
        expect(new SemanticMatcher().mode).toBe('embeddings');
        // A storage error that is not a race is not tried again
        class BrokenDocuments extends RagDocumentRepository {
            async store(): Promise<RagDocument> { throw new Error('disk full'); }
        }
        await expect(new RagService(new BrokenDocuments()).ingest({ scope: alice, source: 'never', text: 'never stored' })).rejects.toThrow('disk full');
    });

    it('the index: nothing while the module is off, a job of a model that is no longer the active one, a cursor, and a row another process just made', async () => {
        config.MODULES.embeddings = false;
        try {
            expect(await index.syncActiveModel()).toBeNull();
            await expect(index.startReindex()).rejects.toMatchObject({ code: 'DISABLED' });
        } finally {
            config.MODULES.embeddings = true;
        }

        // The job of a model that is "indexing" while the configuration already uses another one does nothing
        const other = runEmbedder(16);
        use(other);
        const otherRow = await index.syncActiveModel();
        use(runEmbedder(32));
        await index.runReindex({ modelId: otherRow!.id, generation: otherRow!.generation });
        expect(await dataSource.getRepository(EmbeddingModel).findOneByOrFail({ id: otherRow!.id })).toEqual(expect.objectContaining({ status: 'indexing', done: 0 }));

        // Back on it: a job that stopped in the middle goes on after its cursor (the sources before it are done)
        use(other);
        registerEmbeddingSource({ name: 'aaa_empty_source', count: async () => 0, page: async () => [] });
        try {
            const chunks = await dataSource.getRepository(RagChunk).find({ order: { id: 'ASC' } });
            await dataSource.getRepository(EmbeddingModel).update({ id: otherRow!.id }, { cursor_source: RAG_CHUNK_SOURCE, cursor_id: chunks[0].id, done: 1, total: chunks.length });
            await index.runReindex({ modelId: otherRow!.id, generation: otherRow!.generation });
            const resumed = await dataSource.getRepository(EmbeddingModel).findOneByOrFail({ id: otherRow!.id });
            expect(resumed).toEqual(expect.objectContaining({ status: 'active', done: chunks.length, dimensions: 16 }));
            // The first chunk was "done" by the cursor: it was not embedded again
            expect(await vectors.missing(RAG_CHUNK_SOURCE, other.modelKey, [String(chunks[0].id)])).toEqual([String(chunks[0].id)]);
        } finally {
            unregisterEmbeddingSource('aaa_empty_source');
        }

        // Another process created the row between the read and the insert of this one: this one reads it
        const racing = new EmbeddingIndex();
        const find = (racing as any).find.bind(racing);
        let first = true;
        (racing as any).find = async (model: string) => (first ? ((first = false), null) : find(model));
        expect(await racing.syncActiveModel()).toEqual(expect.objectContaining({ id: otherRow!.id }));
        await dataSource.getRepository(Job).delete({ idempotency_key: Like(`${EMBEDDINGS_REINDEX_JOB}:${otherRow!.id}:%`) });
        use(runEmbedder(32));
        await index.syncActiveModel();
        await worker.runUntilIdle();
    });

    it('a re-indexing that fails on its last attempt says why', async () => {
        const broken: IEmbedder = { provider: 'fake', modelKey: `fake:${run}-broken`, sendsTextOutside: false, embed: async () => { throw new Error('out of memory'); } };
        use(broken);
        const row = await index.syncActiveModel();
        await expect(index.runReindex({ modelId: row!.id, generation: row!.generation }, { isLastAttempt: false })).rejects.toThrow('out of memory');
        expect(await dataSource.getRepository(EmbeddingModel).findOneByOrFail({ id: row!.id })).toEqual(expect.objectContaining({ status: 'indexing' }));
        await expect(index.runReindex({ modelId: row!.id, generation: row!.generation }, { isLastAttempt: true })).rejects.toThrow('out of memory');
        expect(await dataSource.getRepository(EmbeddingModel).findOneByOrFail({ id: row!.id })).toEqual(expect.objectContaining({ status: 'failed', error_message: 'out of memory' }));
        // A failed model stays failed until an admin starts it again
        expect((await index.syncActiveModel())!.status).toBe('failed');
        await dataSource.getRepository(Job).delete({ idempotency_key: Like(`${EMBEDDINGS_REINDEX_JOB}:${row!.id}:%`) });
        use(runEmbedder(32));
    });

    it('multi-tenant: the organization A never reaches the chunks nor the vectors of B, even for the same user and collection', async () => {
        use(runEmbedder(32));
        setTenancyModeForTests('multi');
        const orgA = `${run}-orgA`;
        const orgB = `${run}-orgB`;
        const erin = { space: `${run}-erin`, collection: 'shared' };
        try {
            await runWithTenant(orgA, () => ingest(erin, 'contract', 'The secret contract of organization alpha mentions quasar pricing.'));
            await runWithTenant(orgB, () => ingest(erin, 'contract', 'The contract of organization beta mentions nebula pricing.'));
            const inA = await runWithTenant(orgA, () => rag.search(erin, 'quasar pricing contract', 5, context));
            expect(inA.hits.map(hit => hit.content)).toEqual([expect.stringContaining('alpha')]);
            const inB = await runWithTenant(orgB, () => rag.search(erin, 'quasar pricing contract', 5, context));
            expect(inB.hits.map(hit => hit.content)).toEqual([expect.stringContaining('beta')]);
            expect(inB.hits.some(hit => hit.content.includes('quasar'))).toBe(false);
            // The same source in two organizations is two documents, each one with its organization
            const rows = await dataSource.getRepository(RagDocument).find({ where: { user_id: erin.space } });
            expect(rows.map(row => row.tenant_id).sort()).toEqual([orgA, orgB].sort());
            const vectorTenants = await dataSource.query('SELECT DISTINCT tenant_id FROM embedding_vectors WHERE scope_key = ?', [`${erin.space}/shared`]);
            expect(vectorTenants.map((row: any) => row.tenant_id).sort()).toEqual([orgA, orgB].sort());
            // Without an organization the rows of a tenant are never read (fail closed)
            await expect(rag.search(erin, 'quasar', 5, context)).rejects.toBeInstanceOf(TenantRequiredError);
            // A new model re-indexes each chunk inside its organization: the vectors keep it
            use(runEmbedder(40));
            await index.syncActiveModel();
            await worker.runUntilIdle();
            const reindexed = await dataSource.query('SELECT tenant_id, model FROM embedding_vectors WHERE scope_key = ?', [`${erin.space}/shared`]);
            expect(reindexed.map((row: any) => row.tenant_id).sort()).toEqual([orgA, orgB].sort());
            expect(reindexed.every((row: any) => row.model === `fake:${run}-40`)).toBe(true);
            expect((await runWithTenant(orgB, () => rag.search(erin, 'quasar pricing contract', 5, context))).hits.map(hit => hit.matchedBy))
                .toEqual([['vectors', 'keywords']]);
        } finally {
            setTenancyModeForTests(null);
        }
    });
    it('3.1.8: each new text of a source is a version (who added it and when); the same text adds none; another space sees none', async () => {
        const scope = { space: `${run}-gina`, collection: 'versions' };
        const first = await rag.ingest({ scope, source: 'v.md', text: 'First text about comets.' });
        expect((await rag.ingest({ scope, source: 'v.md', text: 'First text about comets.' })).changed).toBe(false);
        await rag.ingest({ scope, source: 'v.md', text: 'Second text about comets.', uploadedBy: `${run}-hank` });
        await worker.runUntilIdle();
        const { fromAgency, versions } = await rag.versionsOf(scope.space, first.document.id);
        expect(fromAgency).toBe(false);
        expect(versions.map(version => [version.revision, version.uploaded_by, version.char_count]))
            .toEqual([[2, `${run}-hank`, 25], [1, `${run}-gina`, 24]]);
        // The document keeps its space; user_id is who added the current version
        expect(await documentOf(first.document.id)).toEqual(expect.objectContaining({ space: scope.space, user_id: `${run}-hank`, revision: 2 }));
        await expect(rag.versionsOf(`${run}-bob`, first.document.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect((await rag.search(scope, 'comets', 5, context)).hits.map(hit => hit.content)).toEqual(['Second text about comets.']);
    });

    it('3.1.8: an agency shares sources read only: its client workspace finds only the shared ones (fromAgency), never changes them', async () => {
        const originalShape = config.TENANCY.SUB_ACCOUNTS;
        setTenancyModeForTests('multi');
        config.TENANCY.SUB_ACCOUNTS = true;
        const agency = `${run}-agency`;
        const client = `${run}-client`;
        const agencyScope = { space: `org:${agency}`, collection: 'policies' };
        const clientScope = { space: `org:${client}`, collection: 'policies' };
        try {
            const shared = await runWithTenant(agency, () => ingest(agencyScope, 'shared.md', 'The agency policy about zephyr refunds is shared.'));
            const kept = await runWithTenant(agency, () => ingest(agencyScope, 'private.md', 'The private agency note about zephyr margins.'));
            await runWithTenant(client, () => ingest(clientScope, 'own.md', 'The own client rule about zephyr delivery.'));
            const inClient = (agencyId: string | null) => runWithTenant(client, () => rag.search(clientScope, 'zephyr', 5, context, agencyId));
            // Nothing shared yet: only its own
            expect((await inClient(agency)).hits.map(hit => [hit.source, hit.fromAgency === true])).toEqual([['own.md', false]]);
            const updated = await runWithTenant(agency, () => rag.setShared(agency, shared.document.id, true));
            expect(updated.shared_with_clients).toBe(true);
            const found = (await inClient(agency)).hits.map(hit => [hit.source, hit.fromAgency === true]).sort();
            expect(found).toEqual([['own.md', false], ['shared.md', true]]);
            // Without its agency (not a client workspace) the shared ones are not read
            expect((await inClient(null)).hits.map(hit => hit.source)).toEqual(['own.md']);
            // Read only: listed, opened and its versions read; never deleted nor reached when not shared
            const listed = await runWithTenant(client, () => rag.listShared(agency, { collection: null, status: null }, 1, 10));
            expect(listed.rows.map(row => row.source)).toEqual(['shared.md']);
            expect(await runWithTenant(client, () => rag.get(clientScope.space, shared.document.id, agency))).toEqual(expect.objectContaining({ fromAgency: true }));
            const agencyVersions = await runWithTenant(client, () => rag.versionsOf(clientScope.space, shared.document.id, agency));
            expect({ fromAgency: agencyVersions.fromAgency, revisions: agencyVersions.versions.map(version => version.revision) }).toEqual({ fromAgency: true, revisions: [1] });
            await expect(runWithTenant(client, () => rag.get(clientScope.space, kept.document.id, agency))).rejects.toMatchObject({ code: 'NOT_FOUND' });
            await expect(runWithTenant(client, () => rag.remove(clientScope.space, shared.document.id))).rejects.toMatchObject({ code: 'NOT_FOUND' });
            // Stopping the sharing ends it at once
            await runWithTenant(agency, () => rag.setShared(agency, shared.document.id, false));
            expect((await inClient(agency)).hits.map(hit => hit.source)).toEqual(['own.md']);
            // Without the agency shape nobody shares
            config.TENANCY.SUB_ACCOUNTS = false;
            await expect(runWithTenant(agency, () => rag.setShared(agency, shared.document.id, true))).rejects.toMatchObject({ code: 'NOT_AGENCY' });
            expect(await rag.sharingAgencyOf(client)).toBeNull();
        } finally {
            config.TENANCY.SUB_ACCOUNTS = originalShape;
            setTenancyModeForTests(null);
        }
    });

    it('3.1.8: a move of the platform gives each source the space of the new mode; its key and the scopes of its chunks follow', async () => {
        setTenancyModeForTests('multi');
        const org = `${run}-moved`;
        // Two people of the organization had added the same file (before 3.1.8 each one had its own document)
        const ivan = { space: `${run}-ivan`, collection: 'moved' };
        const judy = { space: `${run}-judy`, collection: 'moved' };
        try {
            const first = await runWithTenant(org, () => ingest(ivan, 'same.md', 'The orbit of the moon of ivan.'));
            const second = await runWithTenant(org, () => ingest(judy, 'same.md', 'The orbit of the moon of judy.'));
            const ids = [first.document.id, second.document.id];
            const realign = (multi: boolean) => realignRagSpacesWith((sql, params) => dataSource.query(sql, params as any[]), multi, ids);
            const moved = await realign(true);
            expect(moved.documents).toBe(2);
            const rows = await dataSource.getRepository(RagDocument).find({ where: { id: In(ids) }, order: { id: 'ASC' } });
            expect(rows.map(row => row.space)).toEqual([`org:${org}`, `org:${org}`]);
            // One takes the key of the source in the organization; the other keeps its own (both stay)
            const key = documentKeyOf(org, `org:${org}`, 'moved', 'same.md');
            expect(rows.filter(row => row.document_key === key)).toHaveLength(1);
            expect((await chunksOf(first.document.id)).map(chunk => chunk.scope_key)).toEqual([`org:${org}/moved`]);
            const orgScope = { space: `org:${org}`, collection: 'moved' };
            expect((await runWithTenant(org, () => rag.search(orgScope, 'orbit moon', 5, context))).hits).toHaveLength(2);
            // Nothing left to do: a second run changes nothing
            expect(await realign(true)).toEqual({ documents: 0, chunks: 0, vectors: 0 });
            // Back to single mode: each one goes to who added it
            await realign(false);
            expect((await documentOf(first.document.id)).space).toBe(ivan.space);
            expect((await runWithTenant(org, () => rag.search(ivan, 'orbit moon', 5, context))).hits.map(hit => hit.content))
                .toEqual(['The orbit of the moon of ivan.']);
        } finally {
            setTenancyModeForTests(null);
        }
    });
});
