import { DataSource, In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { RAG_INGEST_JOB, RagService, registerRagIngestJob } from '@TenshiJS/ai/rag/RagService';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { RagDocumentVersion } from '@TenshiJS/entity/RagDocumentVersion';
import { Job } from '@TenshiJS/entity/Job';
import { jobQueue } from '@TenshiJS/queue/JobQueue';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    The search by words of the RAG, without embeddings, on every engine: the FULLTEXT index (MariaDB, MySQL), the text search of
    PostgreSQL and the count of words of SQL Server. The rest of the RAG is in Rag.test.ts, which needs vectors.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const context = { purpose: 'rag:test', userId: `${run}-alice` };
const alice = { space: `${run}-alice`, collection: 'manuals' };
const bob = { space: `${run}-bob`, collection: 'manuals' };

describeWithDb('the search by words of the RAG on every engine', () => {
    let dataSource: DataSource;
    const { vector, embeddings } = config.MODULES;
    const rag = new RagService();
    const sourcesOf = async (scope: typeof alice, question: string) => (await rag.search(scope, question, 3, context)).hits.map(hit => hit.source);

    beforeAll(async () => {
        config.MODULES.vector = config.MODULES.embeddings = false;
        dataSource = await Database.getInstance(applicationEntities(config));
        registerRagIngestJob(jobQueue);
        for (const [scope, source, text] of [
            [alice, 'refunds', 'Refund policy. Customers ask for a refund within 30 days of the purchase.'],
            [alice, 'shipping', 'Shipping. Orders ship in 2 business days with the courier code ZX9000.'],
            [alice, 'office', 'Office hours. The office opens Monday to Friday from 9 to 17.'],
            [alice, 'discounts', "A 100% discount for the winner of the year, with the code it's_free."],
            [bob, 'refunds-of-bob', 'Refund secrets of bob: a refund takes 90 days for bob only.'],
        ] as const) await rag.ingest({ scope, source, text });
        await new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2 }) }).runUntilIdle();
    });

    afterAll(async () => {
        if (dataSource?.isInitialized) {
            const ids = (await dataSource.getRepository(RagDocument).find({ where: { space: Like(`${run}-%`) } })).map(document => document.id);
            for (const entity of [RagChunk, RagDocumentVersion]) await dataSource.getRepository(entity).delete({ document_id: In(ids) } as any);
            for (const id of ids) await dataSource.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${id}:%`) });
            await dataSource.getRepository(RagDocument).delete({ id: In(ids) });
        }
        Object.assign(config.MODULES, { vector, embeddings });
        await Database.closeConnection();
    });

    it('the piece with more of the words goes first, and only in the documents of who asks', async () => {
        const found = await rag.search(alice, 'How many days for a refund?', 3, context);
        expect(found.mode).toBe('keywords');
        expect(found.hits[0]).toEqual(expect.objectContaining({ source: 'refunds', matchedBy: ['keywords'] }));
        expect(found.hits.every(hit => !hit.source.includes('bob'))).toBe(true);
        expect(await sourcesOf(bob, 'refund')).toEqual(['refunds-of-bob']);
    });

    it('ignores capital letters, finds the singular and the plural, and nothing with no words', async () => {
        expect(await sourcesOf(alice, 'courier zx9000')).toEqual(['shipping']);
        expect((await sourcesOf(alice, 'customer offices')).sort()).toEqual(['office', 'refunds']);
        expect(await sourcesOf(alice, 'the and of')).toEqual([]);
        expect(await sourcesOf(alice, 'parking lot')).toEqual([]);
    });

    it('a question with signs of SQL is only a text', async () => {
        for (const question of ["refund'; DELETE FROM rag_chunks; --", 'refund" & | ! ( ) :* <->', 'refund %_[a-z] \\']) {
            expect(await sourcesOf(alice, question)).toContain('refunds');
        }
        expect(await sourcesOf(alice, '%%%%')).toEqual([]);
        expect((await sourcesOf(alice, 'winner discount'))[0]).toBe('discounts');
    });
});
