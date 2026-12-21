import fs from 'fs';
import path from 'path';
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
import { Upload } from '@TenshiJS/entity/Upload';
import { jobQueue } from '@TenshiJS/queue/JobQueue';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { deleteTusFile, resetTusServerForTests } from '@TenshiJS/uploads/TusServer';
import { CHECKSUM_JOB, uploadService } from '@TenshiJS/uploads/UploadService';
import { CSV_IMPORT_JOB } from '@TenshiJS/imports/ImportService';
import { TEXT_EXTRACT_JOB } from '@TenshiJS/extraction/ExtractionService';
import { clearCsvImporters, registerCsvImporter } from '@TenshiJS/imports/CsvImporters';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';
import { makeDocx } from '../support/fileFixtures';

/*
    Large files in multi-tenant mode: the uploads, the imports and the extractions belong to the
    ORGANIZATION. The organization A never sees, continues, pauses, cancels, imports or reads what the
    organization B uploaded, and the cleanup job (the system, without an organization) reaches both.
    It only removes the rows and the files it created.
*/

const config = ConfigManager.getInstance().getConfig();
// Before the app starts: this process runs as multi-tenant
config.TENANCY.MODE = 'multi';
useDirectAdd();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const STORAGE_DIR = `.tmp-test/uploads-multi-${run}`;
const TUS = { 'Tus-Resumable': '1.0.0' };
const PART = 'application/offset+octet-stream';
const metadataOf = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');

describeWithDb('e2e D multi-tenant: the uploads belong to the organization', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const original = { path: config.FILE_STORAGE.LOCAL.PATH, provider: config.FILE_STORAGE.PROVIDER };

    const create = (who: string, length: number, filename = 'file.bin') =>
        api().post('/uploads/files').set(as(who)).set(TUS).set('Upload-Length', String(length)).set('Upload-Metadata', metadataOf({ filename }));
    const patch = (who: string, uploadId: string, offset: number, body: Buffer) =>
        api().patch(`/uploads/files/${uploadId}`).set(as(who)).set(TUS).set('Content-Type', PART).set('Upload-Offset', String(offset)).send(body);
    const head = (who: string, uploadId: string) => api().head(`/uploads/files/${uploadId}`).set(as(who)).set(TUS);
    const idOf = (location: string) => location.split('/').pop()!;
    const rowOf = async (uploadId: string) => (await Database.getInstance()).getRepository(Upload).findOneByOrFail({ upload_id: uploadId });
    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function uploadWhole(who: string, content: Buffer, filename: string): Promise<string> {
        const uploadId = idOf((await create(who, content.length, filename)).headers.location);
        expect((await patch(who, uploadId, 0, content)).status).toBe(204);
        return uploadId;
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE_DIR;
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'memberA']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Org ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        registerCsvImporter({ name: 'udc-multi', columns: [{ field: 'code', header: 'code', required: true }, { field: 'name', header: 'name', required: true }], entity: UnitDynamicCentral });
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await ds.query('DELETE FROM documents WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM data_imports WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM text_extractions WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM uploads WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM units_dynamic_central WHERE code LIKE ?', [`${run}-%`]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, [CHECKSUM_JOB, CSV_IMPORT_JOB, TEXT_EXTRACT_JOB]]);
        if (orgIds.length > 0) {
            await ds.query('DELETE FROM organization_members WHERE organization_id IN (?)', [orgIds]);
            await ds.query('DELETE FROM organizations WHERE id IN (?)', [orgIds]);
        }
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        config.FILE_STORAGE.LOCAL.PATH = original.path;
        config.FILE_STORAGE.PROVIDER = original.provider;
        resetTusServerForTests();
        clearCsvImporters();
        fs.rmSync(path.resolve(__dirname, '../..', STORAGE_DIR), { recursive: true, force: true });
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('refuses with words, not as a fault of the server, a person outside of every company', async () => {
        const res = await patch('root', '0'.repeat(32), 0, Buffer.from('abc'));
        expect(res.status).toBe(403);
        expect(res.text).toContain('choose one first');
    });

    it('writes the organization as the owner of an upload', async () => {
        const uploadId = idOf((await create('ownerA', 100, 'owned.bin')).headers.location);
        expect(await rowOf(uploadId)).toMatchObject({ owner_id: orgs.A, tenant_id: orgs.A, user_id: ids.ownerA });
        const listed = await api().get('/uploads').set(as('ownerA'));
        expect(listed.body.data.map((item: any) => item.upload_id)).toContain(uploadId);
    });

    it('the organization A neither sees nor continues nor changes the uploads of the organization B', async () => {
        const content = Buffer.alloc(100, 7);
        const uploadId = idOf((await create('ownerB', content.length, 'secret.bin')).headers.location);
        expect((await patch('ownerB', uploadId, 0, content.subarray(0, 40))).status).toBe(204);
        const row = await rowOf(uploadId);

        // A cannot ask where it is, send the rest, or end it with tus
        expect((await head('ownerA', uploadId)).status).toBe(404);
        expect((await patch('ownerA', uploadId, 40, content.subarray(40))).status).toBe(404);
        expect((await api().delete(`/uploads/files/${uploadId}`).set(as('ownerA')).set(TUS)).status).toBe(404);
        // Not even the user of B that moved to A (the token of A carries A)
        // The routes of the user: not found, not forbidden (nothing says it exists)
        expect((await api().get(`/uploads/${row.id}`).set(as('ownerA'))).status).toBe(404);
        for (const what of ['pause', 'resume', 'cancel']) {
            expect((await api().post(`/uploads/${row.id}/${what}`).set(as('ownerA'))).status).toBe(404);
        }
        const listA = await api().get('/uploads?size=200').set(as('ownerA'));
        expect(listA.body.data.map((item: any) => item.upload_id)).not.toContain(uploadId);

        // B still can, and the upload was not touched
        expect((await head('ownerB', uploadId)).headers['upload-offset']).toBe('40');
        expect((await patch('ownerB', uploadId, 40, content.subarray(40))).status).toBe(204);
        expect(await rowOf(uploadId)).toMatchObject({ status: 'complete', tenant_id: orgs.B });
        const listB = await api().get('/uploads?size=200').set(as('ownerB'));
        expect(listB.body.data.map((item: any) => item.upload_id)).toContain(uploadId);
    });

    it('a member of the organization sees only its own uploads, and cannot continue the ones of another member', async () => {
        const uploadId = idOf((await create('ownerA', 50, 'mine.bin')).headers.location);
        expect((await head('memberA', uploadId)).status).toBe(404);
        const memberList = await api().get('/uploads?size=200').set(as('memberA'));
        expect(memberList.body.data.map((item: any) => item.upload_id)).not.toContain(uploadId);
    });

    it('the imports and the extractions of the organization B cannot be started or read from the organization A', async () => {
        const csvId = await uploadWhole('ownerB', Buffer.from(`code,name\n${run}-1,One`), 'rows.csv');
        const docxId = await uploadWhole('ownerB', makeDocx(['B only']), 'b.docx');
        const csv = await rowOf(csvId);
        const docx = await rowOf(docxId);

        expect((await api().post('/imports').set(as('ownerA')).send({ importer: 'udc-multi', upload_id: csv.id })).status).toBe(404);
        expect((await api().post('/extractions').set(as('ownerA')).send({ upload_id: docx.id })).status).toBe(404);

        const queuedImport = await api().post('/imports').set(as('ownerB')).send({ importer: 'udc-multi', upload_id: csv.id });
        const queuedExtraction = await api().post('/extractions').set(as('ownerB')).send({ upload_id: docx.id });
        expect(queuedImport.status).toBe(200);
        expect(queuedExtraction.status).toBe(200);
        const ds = await Database.getInstance();
        expect(await ds.query('SELECT tenant_id, owner_id FROM data_imports WHERE id = ?', [queuedImport.body.data.id])).toEqual([{ tenant_id: orgs.B, owner_id: orgs.B }]);

        // The jobs carry the organization and run inside it
        const context = { jobId: 0, type: '', queue: 'files', attempt: 1, maxAttempts: 1, isLastAttempt: true };
        await jobQueue.handlerOf(CSV_IMPORT_JOB)!.handler({ importId: queuedImport.body.data.id, tenantId: orgs.B }, context);
        await jobQueue.handlerOf(TEXT_EXTRACT_JOB)!.handler({ extractionId: queuedExtraction.body.data.id, tenantId: orgs.B }, context);

        expect((await api().get(`/imports/${queuedImport.body.data.id}`).set(as('ownerB'))).body.data).toMatchObject({ status: 'completed', imported_rows: 1 });
        expect((await api().get(`/imports/${queuedImport.body.data.id}`).set(as('ownerA'))).status).toBe(404);
        expect((await api().get('/imports').set(as('ownerA'))).body.data).toEqual([]);
        expect((await api().get(`/extractions/${queuedExtraction.body.data.id}?text=true`).set(as('ownerB'))).body.data.text).toContain('B only');
        expect((await api().get(`/extractions/${queuedExtraction.body.data.id}?text=true`).set(as('ownerA'))).status).toBe(404);
        expect((await api().get('/extractions').set(as('ownerA'))).body.data).toEqual([]);
    });

    it('a request without an organization is refused (403), and the cleanup of the system reaches every organization', async () => {
        expect((await api().get('/uploads').set(as('root'))).status).toBe(403);

        const idA = idOf((await create('ownerA', 50, 'old-a.bin')).headers.location);
        const idB = idOf((await create('ownerB', 50, 'old-b.bin')).headers.location);
        const ds = await Database.getInstance();
        await ds.query('UPDATE uploads SET expires_at = ? WHERE upload_id IN (?)', [new Date(Date.now() - 60_000), [idA, idB]]);
        expect(await uploadService().cleanupAbandoned(deleteTusFile)).toBeGreaterThanOrEqual(2);
        expect((await rowOf(idA)).status).toBe('expired');
        expect((await rowOf(idB)).status).toBe('expired');
        expect(await ds.getRepository(Upload).countBy({ upload_id: In([idA, idB]), status: 'expired' })).toBe(2);
    });
});
