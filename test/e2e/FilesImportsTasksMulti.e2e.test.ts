import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { Like, MoreThanOrEqual } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import EmailService from '@TenshiJS/services/EmailServices/EmailService';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Log } from '@TenshiJS/entity/Log';
import { Job } from '@TenshiJS/entity/Job';
import { jobQueue } from '@TenshiJS/queue/JobQueue';
import { JobRepository } from '@TenshiJS/queue/JobRepository';
import { settledOutcomeOf } from '@TenshiJS/queue/TaskKinds';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetTusServerForTests } from '@TenshiJS/uploads/TusServer';
import { CHECKSUM_JOB } from '@TenshiJS/uploads/UploadService';
import { CSV_IMPORT_JOB } from '@TenshiJS/imports/ImportService';
import { clearCsvImporters, registerCsvImporter } from '@TenshiJS/imports/CsvImporters';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { useDirectAdd } from '../support/directAdd';

/*
    Phase 4, files, imports and background tasks with companies (spec 130, d5 to d7):

      - an import in four steps: the columns of the importer, a preview with the rows that would fail, the import with
        the columns the person matched, the counts, and the rows with errors as a CSV;
      - My tasks (GET /me/jobs): each person sees only what they started, in the company they are in, in words;
      - the jobs of the platform (GET /jobs) and the storage (GET /uploads/storage) are for the super admin only;
      - REQUIRED: a person or a company never sees the uploads, imports or tasks of another company.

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
const STORAGE_DIR = `.tmp-test/files-tasks-${run}`;
const TUS = { 'Tus-Resumable': '1.0.0' };
const PART = 'application/offset+octet-stream';
const IMPORTER = `units-${run}`.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 60);
const metadataOf = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');
const context = { jobId: 0, type: '', queue: 'files', attempt: 1, maxAttempts: 1, isLastAttempt: true };

describeWithDb('e2e phase 4 multi-tenant: files, imports and tasks stay in their company', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const orgs: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const original = { path: config.FILE_STORAGE.LOCAL.PATH, provider: config.FILE_STORAGE.PROVIDER };

    const create = (who: string, length: number, filename: string) =>
        api().post('/uploads/files').set(as(who)).set(TUS).set('Upload-Length', String(length)).set('Upload-Metadata', metadataOf({ filename }));
    const patch = (who: string, uploadId: string, offset: number, body: Buffer) =>
        api().patch(`/uploads/files/${uploadId}`).set(as(who)).set(TUS).set('Content-Type', PART).set('Upload-Offset', String(offset)).send(body);
    const idOf = (location: string) => location.split('/').pop()!;
    async function switchTo(who: string, organizationId: string) {
        const res = await api().post('/me/organization').set(as(who)).send({ organization_id: organizationId });
        expect(res.status).toBe(200);
        tokens[who] = res.body.data.access_token;
    }
    async function uploadWhole(who: string, content: string, filename: string): Promise<string> {
        const bytes = Buffer.from(content);
        const uploadId = idOf((await create(who, bytes.length, filename)).headers.location);
        expect((await patch(who, uploadId, 0, bytes)).status).toBe(204);
        return uploadId;
    }
    const runImportJob = (importId: number, organizationId: string) =>
        jobQueue.handlerOf(CSV_IMPORT_JOB)!.handler({ importId, tenantId: organizationId }, context);
    /**
     * The job of an import, run as the worker would: its status and its outcome written as the worker writes them (a
     * worker of this test would also take the jobs of other tests that share the database).
     */
    async function finishJobOf(importId: number, organizationId: string): Promise<Job> {
        await runImportJob(importId, organizationId);
        const ds = await Database.getInstance();
        await ds.query("UPDATE jobs SET status = 'succeeded', finished_at = ? WHERE idempotency_key = ?", [new Date(), `${CSV_IMPORT_JOB}:${importId}`]);
        const job = await ds.getRepository(Job).findOneByOrFail({ idempotency_key: `${CSV_IMPORT_JOB}:${importId}` });
        const outcome = await settledOutcomeOf(job);
        if (outcome !== null) await new JobRepository().setOutcome(job.id, outcome);
        return ds.getRepository(Job).findOneByOrFail({ id: job.id });
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE_DIR;
        app = await createApp();
        const ds = await Database.getInstance();
        for (const who of ['ownerA', 'ownerB', 'memberA']) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Owner', last_name: who, password: await hashPassword(PASSWORD),
                role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        for (const [who, org] of [['ownerA', 'A'], ['ownerB', 'B']]) {
            const created = await api().post('/organization/add').set(as(who)).send({ name: `Company ${org} ${run}` });
            expect(created.status).toBe(200);
            orgs[org] = created.body.data.id;
            await switchTo(who, orgs[org]);
        }
        expect((await api().post('/organization_member/add').set(as('ownerA')).send({ user_id: ids.memberA })).status).toBe(200);
        await switchTo('memberA', orgs.A);
        registerCsvImporter({
            name: IMPORTER,
            label: { en: 'Units', es: 'Unidades' },
            columns: [
                { field: 'code', header: 'code', required: true, label: { en: 'Code', es: 'Código' } },
                { field: 'name', header: 'name', required: true, label: 'Name', hint: 'What people read' },
            ],
            validate: (row: any) => (row.name === 'bad' ? ['name cannot be "bad"'] : []),
            entity: UnitDynamicCentral,
        });
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        const orgIds = Object.values(orgs);
        await ds.query('DELETE FROM documents WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM data_imports WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM uploads WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM units_dynamic_central WHERE code LIKE ?', [`${run}-%`]);
        await ds.query('DELETE FROM jobs WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type IN (?)', [startedAt, [CHECKSUM_JOB, CSV_IMPORT_JOB]]);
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

    let importA = 0;
    let uploadA = '';
    let jobA: Job;

    it('an import in four steps: the columns, the preview, the import with the matched columns, the counts', async () => {
        // 1. The file: its headers are not the ones of the importer
        uploadA = await uploadWhole('ownerA', `Code number,Label\n${run}-1,One\n${run}-2,Two\n${run}-3,bad\n`, 'units.csv');

        // 2. The columns of the importer, in the language of the person
        const described = await api().get(`/imports/importers/${IMPORTER}`).set(as('ownerA')).set('Accept-Language', 'es');
        expect(described.status).toBe(200);
        expect(described.body.data).toMatchObject({
            name: IMPORTER, label: 'Unidades',
            columns: [{ field: 'code', label: 'Código', required: true }, { field: 'name', label: 'Name', hint: 'What people read', required: true }],
        });
        expect((await api().get('/imports/importers/nobody-has-this').set(as('ownerA'))).status).toBe(404);

        // 3. The preview: without a match the required columns are missing; with it, the wrong row and why
        const unmatched = await api().post('/imports/preview').set(as('ownerA')).send({ importer: IMPORTER, upload_id: uploadA });
        expect(unmatched.status).toBe(200);
        expect(unmatched.body.data).toMatchObject({ headers: ['Code number', 'Label'], missing: ['code', 'name'], rows_checked: 0 });
        const columns = { code: 'Code number', name: 'Label' };
        const preview = await api().post('/imports/preview').set(as('ownerA')).send({ importer: IMPORTER, upload_id: uploadA, columns });
        expect(preview.body.data).toMatchObject({
            missing: [], rows_checked: 3, complete: true, good_rows: 2, failed_rows: 1,
            problems: [{ line: 4, errors: ['name cannot be "bad"'] }],
        });
        expect(preview.body.data.sample[0]).toEqual({ line: 2, values: { code: `${run}-1`, name: 'One' } });
        expect(preview.body.data.columns).toEqual([
            { field: 'code', label: 'Code', required: true, header: 'Code number' },
            { field: 'name', label: 'Name', required: true, header: 'Label' },
        ]);
        // A field the importer does not have is refused (nothing is read)
        expect((await api().post('/imports/preview').set(as('ownerA')).send({ importer: IMPORTER, upload_id: uploadA, columns: { nope: 'x' } })).status).toBe(400);
        // Nothing was saved by the preview
        const ds = await Database.getInstance();
        expect(Number((await ds.query('SELECT COUNT(*) AS n FROM units_dynamic_central WHERE code LIKE ?', [`${run}-%`]))[0].n)).toBe(0);

        // 4. The import: a task of the person, with the name of the file
        const queued = await api().post('/imports').set(as('ownerA')).send({ importer: IMPORTER, upload_id: uploadA, columns });
        expect(queued.status).toBe(200);
        importA = queued.body.data.id;
        expect(queued.body.data).toMatchObject({ file_name: 'units.csv', columns });
        jobA = await finishJobOf(importA, orgs.A);
        expect(jobA).toMatchObject({ user_id: ids.ownerA, organization_id: orgs.A, title: 'units.csv' });
        const done = await api().get(`/imports/${importA}`).set(as('ownerA'));
        expect(done.body.data).toMatchObject({ status: 'completed', processed_rows: 3, imported_rows: 2, failed_rows: 1 });
    });

    it('the rows with errors download as a CSV: the row as it was, with what is wrong', async () => {
        const file = await api().get(`/imports/${importA}/errors.csv`).set(as('ownerA'));
        expect(file.status).toBe(200);
        expect(file.headers['content-type']).toContain('text/csv');
        expect(file.headers['content-disposition']).toContain('units-errors.csv');
        const lines = file.text.replace(/^\uFEFF/, '').trim().split(/\r\n/);
        expect(lines).toEqual(['Code number,Label,Problem', `${run}-3,bad,"name cannot be ""bad"""`]);
    });

    it('My tasks: the person sees what they started, in words, and nobody else does', async () => {
        const mine = await api().get('/me/jobs').set(as('ownerA'));
        expect(mine.status).toBe(200);
        const task = mine.body.data.find((item: any) => item.id === jobA.id);
        expect(task).toEqual(expect.objectContaining({
            kind: 'import', title: 'units.csv', state: 'done', retrying: false, reason: null,
            result: { rows: 3, added: 2, failed: 1 }, link: { kind: 'import', id: importA },
        }));
        // Never the payload or a technical error
        expect(task).not.toHaveProperty('payload');
        expect(task).not.toHaveProperty('last_error');
        expect((await api().get('/me/jobs?state=done').set(as('ownerA'))).body.data.map((item: any) => item.id)).toContain(jobA.id);
        expect((await api().get('/me/jobs?state=failed').set(as('ownerA'))).body.data.map((item: any) => item.id)).not.toContain(jobA.id);
        expect((await api().get('/me/jobs?state=nope').set(as('ownerA'))).status).toBe(400);

        // Another person of the same company, and the other company: not theirs
        expect((await api().get('/me/jobs?size=200').set(as('memberA'))).body.data.map((item: any) => item.id)).not.toContain(jobA.id);
        expect((await api().get('/me/jobs?size=200').set(as('ownerB'))).body.data.map((item: any) => item.id)).not.toContain(jobA.id);
    });

    it('an import that fails as a whole says why in My tasks', async () => {
        const uploadId = await uploadWhole('ownerA', `Something else\n1\n`, 'wrong.csv');
        const queued = await api().post('/imports').set(as('ownerA')).send({ importer: IMPORTER, upload_id: uploadId });
        expect(queued.status).toBe(200);
        const job = await finishJobOf(queued.body.data.id, orgs.A);
        const task = (await api().get('/me/jobs?state=failed').set(as('ownerA'))).body.data.find((item: any) => item.id === job.id);
        expect(job.outcome).toBe('failed');
        expect(task).toMatchObject({ kind: 'import', title: 'wrong.csv', state: 'failed' });
        expect(task.reason).toContain('code');
        // Not in "done"
        expect((await api().get('/me/jobs?state=done&size=200').set(as('ownerA'))).body.data.map((item: any) => item.id)).not.toContain(job.id);
    });

    it('REQUIRED: the company B never sees or touches the uploads, imports or tasks of the company A', async () => {
        // The upload of A: no preview, no import, no pause by its tus id
        expect((await api().post('/imports/preview').set(as('ownerB')).send({ importer: IMPORTER, upload_id: uploadA })).status).toBe(404);
        expect((await api().post('/imports').set(as('ownerB')).send({ importer: IMPORTER, upload_id: uploadA })).status).toBe(404);
        for (const what of ['pause', 'resume', 'cancel']) {
            expect((await api().post(`/uploads/${uploadA}/${what}`).set(as('ownerB'))).status).toBe(404);
        }
        // The import of A: not readable, its rows with errors neither
        expect((await api().get(`/imports/${importA}`).set(as('ownerB'))).status).toBe(404);
        expect((await api().get(`/imports/${importA}/errors.csv`).set(as('ownerB'))).status).toBe(404);
        expect((await api().get('/imports?size=200').set(as('ownerB'))).body.data.map((item: any) => item.id)).not.toContain(importA);
        expect((await api().get('/uploads?size=200').set(as('ownerB'))).body.data.map((item: any) => item.upload_id)).not.toContain(uploadA);
        // A member of A sees neither the import nor the errors of the owner of A (their own only)
        expect((await api().get(`/imports/${importA}/errors.csv`).set(as('memberA'))).status).toBe(404);
        // The jobs of the platform: never for the owner of a company
        expect((await api().get('/jobs').set(as('ownerA'))).status).toBe(403);
        expect((await api().get('/jobs').set(as('ownerB'))).status).toBe(403);
        expect((await api().get(`/jobs/${jobA.id}`).set(as('ownerB'))).status).toBe(403);
        expect((await api().post(`/jobs/${jobA.id}/retry`).set(as('ownerB'))).status).toBe(403);
        // A task of A started from B's own session never appears there either
        const ds = await Database.getInstance();
        const rows = await ds.query('SELECT organization_id FROM jobs WHERE user_id = ?', [ids.ownerB]);
        expect(rows.every((row: any) => row.organization_id === orgs.B)).toBe(true);
    });

    it('pause, resume and cancel work with the id tus gave the upload', async () => {
        const tusId = idOf((await create('ownerA', 100, 'big.bin')).headers.location);
        expect((await api().post(`/uploads/${tusId}/pause`).set(as('ownerA'))).body.data).toMatchObject({ upload_id: tusId, status: 'paused' });
        expect((await api().post(`/uploads/${tusId}/resume`).set(as('ownerA'))).body.data).toMatchObject({ status: 'active' });
        expect((await api().post(`/uploads/${tusId}/cancel`).set(as('ownerA'))).body.data).toMatchObject({ status: 'canceled' });
        expect((await api().post('/uploads/not!an!id/pause').set(as('ownerA'))).status).toBe(400);
    });

    it('the super admin sees every task with who started it and where, and the storage of the platform', async () => {
        const list = await api().get(`/jobs?state=done&organization_id=${orgs.A}&size=200`).set(as('root'));
        expect(list.status).toBe(200);
        const job = list.body.data.find((item: any) => item.id === jobA.id);
        expect(job).toMatchObject({
            kind: 'import', state: 'done', title: 'units.csv', user_id: ids.ownerA, organization_id: orgs.A,
            started_by: 'Owner ownerA', organization: `Company A ${run}`, result: { added: 2, failed: 1 },
        });
        expect(list.body.data.every((item: any) => item.organization_id === orgs.A)).toBe(true);
        expect((await api().get('/jobs?state=nope').set(as('root'))).status).toBe(400);

        const storage = await api().get('/uploads/storage').set(as('root'));
        expect(storage.status).toBe(200);
        expect(storage.body.data).toMatchObject({ provider: 'local', limits: { import_preview_rows: config.UPLOADS.IMPORT_PREVIEW_ROWS } });
        expect(storage.body.data.used_bytes).toBeGreaterThan(0);
        expect(storage.body.data.files).toBeGreaterThanOrEqual(2);
        expect(Array.isArray(storage.body.data.plans)).toBe(true);
        // Never for a company
        expect((await api().get('/uploads/storage').set(as('ownerA'))).status).toBe(403);
        expect((await api().get('/uploads/storage').set(as('memberA'))).status).toBe(403);
    });
});
