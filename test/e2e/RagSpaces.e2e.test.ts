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
import { RagDocumentVersion } from '@TenshiJS/entity/RagDocumentVersion';
import { RagChunk } from '@TenshiJS/entity/RagChunk';
import { RAG_INGEST_JOB } from '@TenshiJS/ai/rag/RagService';
import { AiConversation, AiMessage, AiUsage } from '@TenshiJS/ai/entities';
import { AIProviderFactory } from '@TenshiJS/ai/AIProviderFactory';
import { resetAI } from '@TenshiJS/ai/AI';
import { FakeProvider } from '@TenshiJS/ai/providers/FakeProvider';
import { JobWorker } from '@TenshiJS/queue/JobWorker';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetCapabilitiesCacheForTests } from '@TenshiJS/builtin/auth/services/CapabilitiesService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    3.1.8 in multi-tenant mode with the agency shape: the sources of the RAG belong to the company (the owner of the
    wallet). Every member reads and searches them; only rag.manage adds, replaces or deletes them; each new text is a
    version that says who added it. An agency shares a source, read only, with the client workspace it owns: the
    workspace finds it (from_agency) but can neither change, delete nor share it, and another company never sees it.
    It removes only the rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant, with client workspaces
config.TENANCY.MODE = 'multi';
const originalShape = config.TENANCY.SUB_ACCOUNTS;
config.TENANCY.SUB_ACCOUNTS = true;
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;

describeWithDb('e2e 3.1.8 multi-tenant: the sources of each space, their versions, and what an agency shares', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const worker = new JobWorker({ settings: () => ({ ...config.QUEUE, CONCURRENCY: 2, BACKOFF_BASE_MS: 10, BACKOFF_MAX_MS: 20 }) });
    let policyId = 0;

    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    const ingest = (who: string, body: Record<string, unknown>) => api().post('/rag/documents').set(as(who)).send(body);
    const search = async (who: string, query: string) =>
        (await api().post('/rag/search').set(as(who)).send({ query, collection: 'policies' })).body.data.hits.map((hit: any) => [hit.source, hit.from_agency]);

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        resetCapabilitiesCacheForTests();
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['agOwner', 'member', 'wsOwner', 'bOwner']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        for (const [who, org] of [['agOwner', 'A'], ['wsOwner', 'W'], ['bOwner', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
        }
        // W is a client workspace the agency A still owns (made here as a company, then put under A); the member is a client of A
        await ds.query("UPDATE organizations SET parent_id = ?, billing_mode = 'each' WHERE id = ?", [orgs.A, orgs.W]);
        await ds.query("INSERT INTO organization_members (organization_id, user_id, role_code, status, added_by) VALUES (?, ?, ?, 'active', ?)",
            [orgs.A, ids.member, config.ROLES.CLIENT_ROLE, ids.agOwner]);
        await switchTo('agOwner', orgs.A);
        await switchTo('member', orgs.A);
        await switchTo('wsOwner', orgs.W);
        await switchTo('bOwner', orgs.B);
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const orgIds = Object.values(orgs);
        const documents = await ds.getRepository(RagDocument).find({ where: { space: In(orgIds.map(id => `org:${id}`)) } });
        const documentIds = documents.map(document => document.id);
        if (documentIds.length > 0) {
            for (const id of documentIds) await ds.getRepository(Job).delete({ idempotency_key: Like(`${RAG_INGEST_JOB}:${id}:%`) });
            await ds.getRepository(RagChunk).delete({ document_id: In(documentIds) });
            await ds.getRepository(RagDocumentVersion).delete({ document_id: In(documentIds) });
            await ds.getRepository(RagDocument).delete({ id: In(documentIds) });
        }
        // 3.1.9: the chat of the last test
        const userIds = Object.values(ids);
        if (userIds.length > 0) {
            const conversations = (await ds.getRepository(AiConversation).find({ where: { user_id: In(userIds) } })).map(conversation => conversation.id);
            if (conversations.length > 0) await ds.getRepository(AiMessage).delete({ conversation_id: In(conversations) });
            await ds.getRepository(AiConversation).delete({ user_id: In(userIds) });
            await ds.getRepository(AiUsage).delete({ user_id: In(userIds) });
        }
        resetAI();
        if (orgIds.length > 0) {
            await ds.query('UPDATE organizations SET parent_id = NULL WHERE id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        config.TENANCY.SUB_ACCOUNTS = originalShape;
        resetCapabilitiesCacheForTests();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('the sources are the company\'s: every member reads and searches them, only rag.manage changes them, and each version says who', async () => {
        const added = await ingest('agOwner', { source: 'policy.md', text: 'Quasar refunds take 10 days.', collection: 'policies' });
        expect(added.status).toBe(200);
        expect(added.body.data).toEqual(expect.objectContaining({ uploaded_by: ids.agOwner, shared_with_clients: false, from_agency: false }));
        policyId = added.body.data.id;
        // A member without rag.manage reads and searches, but neither adds nor deletes
        expect((await ingest('member', { source: 'mine.md', text: 'A note of the member.', collection: 'policies' })).status).toBe(403);
        await worker.runUntilIdle();
        // 3.1.17: the list says who added each source, by name
        expect((await api().get('/rag/documents').set(as('member'))).body.data.map((document: any) => [document.source, document.uploaded_by_name]))
            .toEqual([['policy.md', 'Ana Ejemplo agOwner']]);
        expect(await search('member', 'quasar refunds')).toEqual([['policy.md', false]]);
        expect((await api().delete(`/rag/documents/${policyId}`).set(as('member'))).status).toBe(403);
        // A new text from another person with rag.manage would be a new version of the same source: here, the owner again
        const replaced = await ingest('agOwner', { source: 'policy.md', text: 'Quasar refunds take 12 days.', collection: 'policies' });
        expect(replaced.body.data).toEqual(expect.objectContaining({ id: policyId, revision: 2 }));
        await worker.runUntilIdle();
        const versions = await api().get(`/rag/documents/${policyId}/versions`).set(as('member'));
        expect(versions.status).toBe(200);
        expect(versions.body.data.map((version: any) => [version.revision, version.uploaded_by])).toEqual([[2, ids.agOwner], [1, ids.agOwner]]);
        // 3.1.27: every member reads its text; only a role with rag.download takes the file, and it is in the audit log
        const text = await api().get(`/rag/documents/${policyId}/text`).set(as('member'));
        expect(text.body.data).toEqual(expect.objectContaining({ source: 'policy.md', kind: 'text', cut: false, can_download: false }));
        expect((await api().get(`/rag/documents/${policyId}/file`).set(as('member'))).status).toBe(403);
        const file = await api().get(`/rag/documents/${policyId}/file`).set(as('agOwner'));
        expect({ status: file.status, name: file.headers['content-disposition'], text: file.text }).toEqual({ status: 200, name: 'attachment; filename="policy.md"', text: text.body.data.text });
        expect(await (await Database.getInstance()).getRepository(AuditLog).count({ where: { action: 'rag_document.downloaded', entity_id: String(policyId) } })).toBe(1);
        // Another company sees nothing of it, neither its text nor its file
        for (const path of ['', '/text', '/file', '/versions']) expect((await api().get(`/rag/documents/${policyId}${path}`).set(as('bOwner'))).status).toBe(404);
        expect(await search('bOwner', 'quasar refunds')).toEqual([]);
    });

    it('an agency shares a source read only with its client workspace; the workspace can neither change, delete nor share it', async () => {
        expect(await search('wsOwner', 'quasar refunds')).toEqual([]);
        expect((await api().get('/rag/shared').set(as('wsOwner'))).body.data).toEqual([]);
        const share = (who: string, shared: boolean, id: number = policyId) =>
            api().patch(`/rag/documents/${id}`).set(as(who)).send({ shared_with_clients: shared });
        expect((await share('member', true)).status).toBe(403);
        const shared = await share('agOwner', true);
        expect({ status: shared.status, shared: shared.body.data?.shared_with_clients }).toEqual({ status: 200, shared: true });

        expect(await search('wsOwner', 'quasar refunds')).toEqual([['policy.md', true]]);
        const listed = await api().get('/rag/shared').set(as('wsOwner'));
        expect(listed.body.data.map((document: any) => [document.source, document.from_agency, document.uploaded_by])).toEqual([['policy.md', true, null]]);
        // Its own sources stay apart
        expect((await api().get('/rag/documents').set(as('wsOwner'))).body.data).toEqual([]);
        const opened = await api().get(`/rag/documents/${policyId}`).set(as('wsOwner'));
        expect(opened.body.data).toEqual(expect.objectContaining({ id: policyId, from_agency: true, uploaded_by: null }));
        const versions = await api().get(`/rag/documents/${policyId}/versions`).set(as('wsOwner'));
        expect(versions.body.data.map((version: any) => version.uploaded_by)).toEqual([null, null]);
        // 3.1.27: it reads the text, but the file of its agency is never downloaded
        expect((await api().get(`/rag/documents/${policyId}/text`).set(as('wsOwner'))).body.data.can_download).toBe(false);
        expect((await api().get(`/rag/documents/${policyId}/file`).set(as('wsOwner'))).status).toBe(403);
        // Read only: not deleted, not shared again from the workspace; its own source cannot be shared (it is not an agency)
        expect((await api().delete(`/rag/documents/${policyId}`).set(as('wsOwner'))).status).toBe(404);
        const own = await ingest('wsOwner', { source: 'own.md', text: 'The own quasar delivery rule of the workspace.', collection: 'policies' });
        expect(own.status).toBe(200);
        await worker.runUntilIdle();
        expect((await share('wsOwner', true, own.body.data.id)).status).toBe(409);
        expect((await search('wsOwner', 'quasar')).sort()).toEqual([['own.md', false], ['policy.md', true]]);
        // Another company is no client of the agency
        expect(await search('bOwner', 'quasar refunds')).toEqual([]);
        expect((await api().get('/rag/shared').set(as('bOwner'))).body.data).toEqual([]);

        // Stopping the sharing ends it at once; both changes are audited
        expect((await share('agOwner', false)).status).toBe(200);
        expect(await search('wsOwner', 'quasar refunds')).toEqual([['own.md', false]]);
        const ds = await Database.getInstance();
        expect(await ds.getRepository(AuditLog).count({ where: { action: 'rag_document.sharing_changed', entity_id: String(policyId) } })).toBe(2);
    });

    it('3.1.9: the chat of a client workspace with sources reads the ones its agency shares, and says so', async () => {
        resetAI();
        AIProviderFactory.useProvider(new FakeProvider({ handler: (req) => (req.system?.includes('numbered sources') ? 'Write short sentences [1].' : null) }));
        const guide = await ingest('agOwner', { source: 'guide.md', text: 'Zircon style guide: write short sentences.' });
        expect(guide.status).toBe(200);
        expect((await api().patch(`/rag/documents/${guide.body.data.id}`).set(as('agOwner')).send({ shared_with_clients: true })).status).toBe(200);
        await worker.runUntilIdle();

        const asked = await api().post('/ai/chat').set(as('wsOwner')).send({ message: 'What does the zircon style guide say?', sources: true });
        expect(asked.status).toBe(200);
        expect(asked.body.data.citations.map((citation: any) => [citation.source, citation.from_agency])).toEqual([['guide.md', true]]);
        // Another company is no client of the agency: nothing found, no model (3.1.23: without the app, where it could look too)
        expect((await api().post('/ai/chat').set(as('bOwner')).send({ message: 'What does the zircon style guide say?', sources: true, general: false, app: false })).body.data.finish_reason)
            .toBe('no_sources');
        // 3.2.5: what the chat says before a question: the files the AI may read (the agency's shared one counts; none in B)
        const files = async (who: string) => (await api().get('/ai/knowledge').set(as(who))).body.data.files;
        expect(await files('wsOwner')).toBeGreaterThanOrEqual(1);
        expect(await files('agOwner')).toBeGreaterThanOrEqual(1);
        expect(await files('bOwner')).toBe(0);
    });
});
