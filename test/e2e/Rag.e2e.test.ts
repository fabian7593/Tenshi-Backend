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
import { Job } from '@TenshiJS/entity/Job';
import { RagDocument } from '@TenshiJS/entity/RagDocument';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { RagDocumentVersion } from '@TenshiJS/entity/RagDocumentVersion';
import { TextExtraction } from '@TenshiJS/entity/TextExtraction';
import { AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { RAG_INGEST_JOB } from '@TenshiJS/ai/rag/RagService';
import { getFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { ragPrivacyHandler } from '@TenshiJS/builtin/rag/privacy/RagPrivacy';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { ANALYST_ROLE, ensureAnalystRole } from '../support/rbac';

/*
    The routes of the module rag (keywords only: the module embeddings is off, as by default): a document
    is saved and indexed by a job of the queue, the same text again does nothing, the searches and the
    questions keep to the documents of the user, the answer cites its sources, a finished text extraction
     is indexed too, the owner (or an admin) deletes it, the account export and erasure reach it,
    and the module turned off answers 404. It removes only the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e: the RAG (documents by the queue, keyword search, answers with citations)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    let removeAnalystRole: () => Promise<void> = async () => undefined;
    // Every document this run created (the erasure of an account deletes some: their jobs are removed by these ids)
    const documentIds = new Set<number>();

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({
            handler: (request) => (request.system?.includes('numbered sources') ? 'You have 30 days [1].' : null),
        }));
        app = await createApp();
        // The search here is the one by words: a project with a module that needs the embeddings has them on
        config.MODULES.embeddings = false;
        const ds = await Database.getInstance();
        removeAnalystRole = await ensureAnalystRole();
        const roles: Record<string, string> = { ana: config.ROLES.CLIENT_ROLE, bob: config.ROLES.CLIENT_ROLE, boss: config.ROLES.ADMIN_ROLE, analyst: ANALYST_ROLE };
        for (const [who, role] of Object.entries(roles)) {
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
        for (const id of new Set([...documentIds, ...documents.map(document => document.id)])) {
            await ds.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${id}:%`) });
        }
        if (documents.length > 0) {
            await ds.getRepository(RagChunk).delete({ document_id: In(documents.map(document => document.id)) });
            await ds.getRepository(RagDocumentVersion).delete({ document_id: In(documents.map(document => document.id)) });
            await ds.getRepository(RagDocument).delete({ id: In(documents.map(document => document.id)) });
        }
        await ds.getRepository(TextExtraction).delete({ user_id: In(userIds) });
        await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await removeAnalystRole();
        resetAI();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    const ingest = async (who: string, body: Record<string, unknown>) => {
        const res = await api().post('/rag/documents').set(as(who)).send(body);
        if (res.body?.data?.id) documentIds.add(res.body.data.id);
        return res;
    };

    it('a document is queued, a job indexes it, the same text again does nothing, and a new text is indexed again', async () => {
        const queued = await ingest('ana', { source: 'refunds.md', text: 'Refund policy. You can ask for a refund within 30 days of the purchase.', collection: 'manuals' });
        expect(queued.status).toBe(200);
        expect(queued.body.data).toEqual(expect.objectContaining({ source: 'refunds.md', collection: 'manuals', status: 'queued', revision: 1, chunk_count: 0 }));
        expect(queued.body.data).not.toHaveProperty('content');
        const id = queued.body.data.id;
        expect((await api().get(`/rag/documents/${id}`).set(as('ana'))).body.data.status).toBe('queued');

        await worker.runUntilIdle();
        expect((await api().get(`/rag/documents/${id}`).set(as('ana'))).body.data).toEqual(expect.objectContaining({ status: 'indexed', chunk_count: 1 }));

        const again = await ingest('ana', { source: 'refunds.md', text: 'Refund policy. You can ask for a refund within 30 days of the purchase.', collection: 'manuals' });
        expect(again.status).toBe(200);
        expect(again.body.data).toEqual(expect.objectContaining({ id, revision: 1, status: 'indexed' }));
        const changed = await ingest('ana', { source: 'refunds.md', text: 'Refund policy. You can ask for a refund within 30 days. Shipping is free.', collection: 'manuals' });
        expect(changed.body.data).toEqual(expect.objectContaining({ id, revision: 2, status: 'queued', uploaded_by: ids.ana, shared_with_clients: false, from_agency: false }));
        await worker.runUntilIdle();
        // 3.1.8: each new text is a version that says who added it; only its owner sees them
        const versions = await api().get(`/rag/documents/${id}/versions`).set(as('ana'));
        expect(versions.status).toBe(200);
        expect(versions.body.data.map((version: any) => [version.revision, version.uploaded_by])).toEqual([[2, ids.ana], [1, ids.ana]]);
        expect((await api().get(`/rag/documents/${id}/versions`).set(as('bob'))).status).toBe(404);
        // The ingestion is audited (only when something changed)
        const ds = await Database.getInstance();
        const audits = await ds.getRepository(AuditLog).find({ where: { action: 'rag_document.ingested', entity_id: String(id) } });
        expect(audits).toHaveLength(2);
    });

    it('searches and questions keep to the documents of the user, and the answer cites its sources', async () => {
        await ingest('ana', { source: 'office.md', text: 'Office hours. The office opens Monday to Friday from 9 to 17.', collection: 'manuals' });
        await ingest('bob', { source: 'refunds-of-bob.md', text: 'Refund rule of bob: a refund takes 90 days.', collection: 'manuals' });
        await worker.runUntilIdle();

        const search = await api().post('/rag/search').set(as('ana')).send({ query: 'refund days', collection: 'manuals', k: 3 });
        expect(search.status).toBe(200);
        expect(search.body.data.mode).toBe('keywords');
        expect(search.body.data.hits[0]).toEqual(expect.objectContaining({ n: 1, source: 'refunds.md', matched_by: ['keywords'] }));
        expect(search.body.data.hits.some((hit: any) => hit.source.includes('bob'))).toBe(false);
        expect((await api().post('/rag/search').set(as('bob')).send({ query: 'refund days', collection: 'manuals' })).body.data.hits.map((hit: any) => hit.source))
            .toEqual(['refunds-of-bob.md']);
        // Another collection has nothing
        expect((await api().post('/rag/search').set(as('ana')).send({ query: 'refund' })).body.data.hits).toEqual([]);

        const ask = await api().post('/rag/ask').set(as('ana')).send({ question: 'How many days do I have for a refund?', collection: 'manuals' });
        expect(ask.status).toBe(200);
        expect(ask.body.data).toEqual(expect.objectContaining({ answer: 'You have 30 days [1].', grounded: true, mode: 'keywords', provider: 'fake' }));
        expect(ask.body.data.citations).toEqual([expect.objectContaining({ n: 1, source: 'refunds.md', chunk_index: 0 })]);
        expect(ask.body.data.citations[0].excerpt).toContain('Refund policy');
        expect(ask.body.data.usage.total_tokens).toBeGreaterThan(0);
        const nothing = await api().post('/rag/ask').set(as('ana')).send({ question: 'parking lot', collection: 'manuals' });
        expect(nothing.body.data).toEqual(expect.objectContaining({ grounded: false, citations: [], sources: [] }));
    });

    it('the text of a finished extraction is indexed; another user\'s or an unfinished one is refused', async () => {
        const ds = await Database.getInstance();
        const extraction = (user: string, fields: Partial<TextExtraction>) => ds.getRepository(TextExtraction).save(Object.assign(new TextExtraction(), {
            owner_id: user, user_id: user, tenant_id: null, source_key: `uploads/${run}`, source_name: 'invoice.pdf', kind: 'pdf', status: 'completed',
            text: 'The invoice total is forty two euros, due in fifteen days.', ...fields,
        }));
        const done = await extraction(ids.ana, {});
        const queued = await ingest('ana', { extraction_id: done.id, title: 'Invoice' });
        expect(queued.status).toBe(200);
        expect(queued.body.data).toEqual(expect.objectContaining({ source: 'invoice.pdf', title: 'Invoice', extraction_id: done.id, collection: 'default' }));
        await worker.runUntilIdle();
        expect((await api().post('/rag/search').set(as('ana')).send({ query: 'invoice total' })).body.data.hits[0].source).toBe('invoice.pdf');

        // 3.1.27: the text to read on the screen, and the original file while the storage has it (else its text)
        const path = `/rag/documents/${queued.body.data.id}`;
        expect((await api().get(`${path}/text`).set(as('ana'))).body.data).toEqual(expect.objectContaining({ kind: 'pdf', text: done.text, cut: false, can_download: true }));
        const asText = await api().get(`${path}/file`).set(as('ana'));
        expect(asText.headers['content-disposition']).toBe('attachment; filename="invoice.pdf.txt"');
        expect(asText.text).toBe(done.text);
        await getFileStorage().save(`uploads/${run}`, Buffer.from('%PDF-original'));
        const original = await api().get(`${path}/file`).set(as('ana'));
        expect(original.headers['content-disposition']).toBe('attachment; filename="invoice.pdf"');
        expect(String(original.body)).toBe('%PDF-original');
        // Another person: neither the text nor the file
        expect((await api().get(`${path}/text`).set(as('bob'))).status).toBe(404);
        expect((await api().get(`${path}/file`).set(as('bob'))).status).toBe(404);
        // Removed, "it cannot be undone": the text read from its file goes with it
        const old = await extraction(ids.ana, { source_name: 'old-invoice.pdf', text: 'An older invoice of ten euros.' });
        const added = await ingest('ana', { extraction_id: old.id });
        expect((await api().delete(`/rag/documents/${added.body.data.id}`).set(as('ana'))).status).toBe(200);
        expect((await ds.getRepository(TextExtraction).findOneByOrFail({ id: old.id })).text).toBeNull();
        expect((await ds.getRepository(TextExtraction).findOneByOrFail({ id: done.id })).text).toBe(done.text);
        // Its upload is still read by "Invoice": the file stays
        expect(await getFileStorage().exists(`uploads/${run}`)).toBe(true);
        // A file no other source reads goes with its source
        await getFileStorage().save(`uploads/${run}-alone`, Buffer.from('%PDF-alone'));
        const alone = await extraction(ids.ana, { source_name: 'alone.pdf', source_key: `uploads/${run}-alone`, text: 'A lone file about the parking.' });
        const single = await ingest('ana', { extraction_id: alone.id });
        expect((await api().delete(`/rag/documents/${single.body.data.id}`).set(as('ana'))).status).toBe(200);
        expect(await getFileStorage().exists(`uploads/${run}-alone`)).toBe(false);

        const ofBob = await extraction(ids.bob, {});
        expect((await ingest('ana', { extraction_id: ofBob.id })).status).toBe(404);
        const running = await extraction(ids.ana, { status: 'running', text: null });
        const notReady = await ingest('ana', { extraction_id: running.id });
        expect(notReady.status).toBe(409);
        expect(notReady.body.info).toBe('The text is not extracted yet');
    });

    it('lists, reads and deletes: each user their own, the admin the ones of everybody; mistakes are 400, 401, 403 and 404', async () => {
        const mine = await api().get('/rag/documents').set(as('ana')).query({ collection: 'manuals', size: 50 });
        expect(mine.status).toBe(200);
        expect(mine.body.data.map((document: any) => document.source).sort()).toEqual(['office.md', 'refunds.md']);
        expect(mine.body.pagination).toEqual(expect.objectContaining({ total: 2 }));
        expect((await api().get('/rag/documents').set(as('ana')).query({ status: 'indexed', size: 50 })).body.data.length).toBe(3);
        const all = await api().get('/rag/documents').set(as('boss')).query({ size: 200 });
        expect(all.body.data.map((document: any) => document.source)).toEqual(expect.arrayContaining(['refunds.md', 'refunds-of-bob.md']));

        const office = mine.body.data.find((document: any) => document.source === 'office.md');
        expect((await api().get(`/rag/documents/${office.id}`).set(as('bob'))).status).toBe(404);
        expect((await api().delete(`/rag/documents/${office.id}`).set(as('bob'))).status).toBe(404);
        const deleted = await api().delete(`/rag/documents/${office.id}`).set(as('ana'));
        expect(deleted.status).toBe(200);
        expect(deleted.body.data).toEqual(expect.objectContaining({ id: office.id, chunk_count: 0 }));
        expect((await api().get(`/rag/documents/${office.id}`).set(as('ana'))).status).toBe(404);
        expect((await api().post('/rag/search').set(as('ana')).send({ query: 'office monday', collection: 'manuals' })).body.data.hits).toEqual([]);
        const ds = await Database.getInstance();
        expect(await ds.getRepository(AuditLog).count({ where: { action: 'rag_document.deleted', entity_id: String(office.id) } })).toBe(1);
        // The admin deletes the document of somebody else
        const ofBob = all.body.data.find((document: any) => document.source === 'refunds-of-bob.md');
        expect((await api().delete(`/rag/documents/${ofBob.id}`).set(as('boss'))).status).toBe(200);

        expect((await ingest('ana', { text: 'no source' })).status).toBe(400);
        expect((await ingest('ana', { source: 's', text: 't', collection: '../etc' })).body.info).toContain('"collection" may only have');
        expect((await api().post('/rag/search').set(as('ana')).send({})).status).toBe(400);
        expect((await api().post('/rag/search').set(as('ana')).send({ query: 'x', k: 99 })).status).toBe(400);
        expect((await api().get('/rag/documents').set(as('ana')).query({ status: 'lost' })).status).toBe(400);
        expect((await api().get('/rag/documents/abc').set(as('ana'))).status).toBe(400);
        expect((await api().delete('/rag/documents/abc').set(as('ana'))).status).toBe(400);
        // Without a token, or with a bad one, the middleware refuses the request: 401, no session
        expect((await api().post('/rag/search').set('x-api-key', apiKey).send({ query: 'x' })).status).toBe(401);
        expect((await api().post('/rag/search').set({ authorization: 'Bearer not-a-token', 'x-api-key': apiKey }).send({ query: 'x' })).status).toBe(401);
        // A role without the permissions of the module RAG
        expect((await api().post('/rag/search').set(as('analyst')).send({ query: 'refund' })).status).toBe(403);
        expect((await api().get('/rag/documents').set(as('analyst'))).status).toBe(403);
    });

    it('3.1.8, single mode: nothing is shared (403 without rag.manage, 409 for the admin), and /rag/shared is empty', async () => {
        const document = await ingest('ana', { source: 'share.md', text: 'A text the admin would like to share.' });
        const patch = (who: string, body: Record<string, unknown>) => api().patch(`/rag/documents/${document.body.data.id}`).set(as(who)).send(body);
        expect((await patch('ana', { shared_with_clients: true })).status).toBe(403);
        expect((await patch('boss', {})).status).toBe(400);
        expect((await patch('boss', { shared_with_clients: true })).status).toBe(409);
        const shared = await api().get('/rag/shared').set(as('ana'));
        expect({ status: shared.status, data: shared.body.data }).toEqual({ status: 200, data: [] });
    });

    it('the export of the account has the documents with their text, and the erasure removes documents and chunks', async () => {
        const ds = await Database.getInstance();
        await ingest('bob', { source: 'notes.md', text: 'Personal notes of bob about the warranty.' });
        await worker.runUntilIdle();
        const exported: any = await ds.transaction(manager => ragPrivacyHandler.export!({ userId: ids.bob, manager } as any));
        expect(exported.documents.map((document: any) => document.source)).toEqual(['notes.md']);
        expect(exported.documents[0].content).toContain('warranty');
        await ds.transaction(manager => ragPrivacyHandler.erase!({ userId: ids.bob, manager } as any));
        expect(await ds.getRepository(RagDocument).count({ where: { user_id: ids.bob } })).toBe(0);
        expect(await ds.query('SELECT COUNT(*) AS n FROM rag_chunks WHERE scope_key LIKE ?', [`${ids.bob}/%`])).toEqual([{ n: '0' }]);
    });

    it('turned off, its routes answer 404 with the reason (the data stays)', async () => {
        config.MODULES.rag = false;
        try {
            const off = await api().post('/rag/search').set(as('ana')).send({ query: 'refund', collection: 'manuals' });
            expect(off.status).toBe(404);
            expect(off.body.info).toContain('MODULES.rag');
        } finally {
            config.MODULES.rag = true;
        }
        expect((await api().post('/rag/search').set(as('ana')).send({ query: 'refund', collection: 'manuals' })).body.data.hits.length).toBe(1);
    });

    it('without the module ai the documents and the searches still work; only the answers wait for it (503)', async () => {
        config.MODULES.ai = false;
        try {
            const search = await api().post('/rag/search').set(as('ana')).send({ query: 'refund', collection: 'manuals' });
            expect(search.status).toBe(200);
            expect(search.body.data.hits.length).toBe(1);
            const ask = await api().post('/rag/ask').set(as('ana')).send({ question: 'How many days for a refund?', collection: 'manuals' });
            expect(ask.status).toBe(503);
            expect(ask.body.info).toContain('MODULES.ai');
        } finally {
            config.MODULES.ai = true;
        }
    });
});
