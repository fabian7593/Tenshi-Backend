import fs from 'fs';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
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
import { Document } from '@TenshiJS/entity/Document';
import { bumpStamp } from '@TenshiJS/cache/VersionStamps';
import { getPlanCatalog } from '@TenshiJS/billing/PlanCatalog';
import { jobQueue } from '@TenshiJS/queue/JobQueue';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { resetTusServerForTests, deleteTusFile } from '@TenshiJS/uploads/TusServer';
import { CHECKSUM_JOB, uploadService } from '@TenshiJS/uploads/UploadService';
import { createSignedDownload } from '@TenshiJS/uploads/SignedDownloads';
import { CSV_IMPORT_JOB } from '@TenshiJS/imports/ImportService';
import { TEXT_EXTRACT_JOB } from '@TenshiJS/extraction/ExtractionService';
import { clearCsvImporters, registerCsvImporter } from '@TenshiJS/imports/CsvImporters';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { uploadsModule } from '@TenshiJS/builtin/uploads/UploadsModule';
import { uploadPrivacyHandler } from '@TenshiJS/builtin/uploads/privacy/UploadPrivacy';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { ensureAnalystRole, ANALYST_ROLE } from '../support/rbac';
import { makeDocx, makePdf } from '../support/fileFixtures';

/*
    Large files end to end, with the local folder: the tus protocol (create, parts, cut and resume, wrong
    checksums, the limit of the plan), the progress and the pause, resume and cancel of the user, the
    cleanup of what was abandoned, the document a finished upload makes, downloads with Range (206 and
    416), signed addresses (valid, expired and altered), a CSV import with bad rows and the text of a
    PDF and a DOCX. It removes only the rows and the files it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const emailOf = (who: string) => `${run}-${who}@example.com`;
const STORAGE_DIR = `.tmp-test/uploads-e2e-${run}`;
const TUS = { 'Tus-Resumable': '1.0.0' };
const PART = 'application/offset+octet-stream';

const metadataOf = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');
const sha256 = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describeWithDb('e2e D: large files (local folder)', () => {
    let app: Express;
    const api = () => request(app);
    const tokens: Record<string, string> = {};
    const ids: Record<string, string> = {};
    const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}`, 'x-api-key': apiKey });
    const original = { path: config.FILE_STORAGE.LOCAL.PATH, provider: config.FILE_STORAGE.PROVIDER };
    let removeAnalystRole: () => Promise<void> = async () => undefined;
    let planId = 0;

    const create = (who: string, length: number, metadata: Record<string, string> = { filename: 'file.bin' }) =>
        api().post('/uploads/files').set(as(who)).set(TUS).set('Upload-Length', String(length)).set('Upload-Metadata', metadataOf(metadata));
    const patch = (who: string, uploadId: string, offset: number, body: Buffer) =>
        api().patch(`/uploads/files/${uploadId}`).set(as(who)).set(TUS).set('Content-Type', PART).set('Upload-Offset', String(offset)).send(body);
    const head = (who: string, uploadId: string) => api().head(`/uploads/files/${uploadId}`).set(as(who)).set(TUS);
    const idOf = (location: string) => location.split('/').pop()!;
    /** Creates an upload and sends all of [content] in one part; returns its tus id */
    async function uploadWhole(who: string, content: Buffer, metadata: Record<string, string>): Promise<string> {
        const created = await create(who, content.length, metadata);
        expect(created.status).toBe(201);
        const uploadId = idOf(created.headers.location);
        expect((await patch(who, uploadId, 0, content)).status).toBe(204);
        return uploadId;
    }
    const rowOf = async (uploadId: string) => (await Database.getInstance()).getRepository(Upload).findOneByOrFail({ upload_id: uploadId });
    /** The progress is written just after the answer of a part: wait for it */
    async function eventually<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
        let value = await read();
        for (let attempt = 0; attempt < 40 && !done(value); attempt++) {
            await sleep(50);
            value = await read();
        }
        return value;
    }
    /** Runs the job a route queued (the worker of the queue does not run in the tests) */
    async function runJob(type: string, payload: unknown) {
        const registered = jobQueue.handlerOf(type)!;
        await registered.handler(payload, { jobId: 0, type, queue: 'files', attempt: 1, maxAttempts: 1, isLastAttempt: true });
    }
    async function setPlanLimit(megabytes: number | null) {
        const ds = await Database.getInstance();
        await ds.query("DELETE FROM plan_limits WHERE plan_id = ? AND metric = 'uploads.max_file_mb'", [planId]);
        if (megabytes !== null) {
            await ds.query("INSERT INTO plan_limits (plan_id, metric, limit_value) VALUES (?, 'uploads.max_file_mb', ?)", [planId, megabytes]);
        }
        await bumpStamp('plans');
        await getPlanCatalog().invalidate();
    }

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        config.FILE_STORAGE.PROVIDER = 'local';
        config.FILE_STORAGE.LOCAL.PATH = STORAGE_DIR;
        app = await createApp();
        const ds = await Database.getInstance();
        removeAnalystRole = await ensureAnalystRole();
        const roles: Record<string, string> = { ana: config.ROLES.CLIENT_ROLE, bob: config.ROLES.CLIENT_ROLE, analyst: ANALYST_ROLE, boss: config.ROLES.ADMIN_ROLE };
        for (const [who, role] of Object.entries(roles)) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: emailOf(who), first_name: 'Ana', last_name: `Ejemplo ${who}`, password: await hashPassword(PASSWORD),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
            tokens[who] = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: emailOf(who), password: PASSWORD })).body.data.access_token;
        }
        tokens.root = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email: config.SUPER_ADMIN.USER_EMAIL, password: config.SUPER_ADMIN.PASSWORD })).body.data.access_token;
        const plan = (await getPlanCatalog().snapshot()).defaultPlan;
        expect(plan).not.toBeNull();
        planId = plan!.id;
    });

    afterAll(async () => {
        await setPlanLimit(null);
        const ds = await Database.getInstance();
        const userIds = Object.values(ids);
        await ds.query('DELETE FROM documents WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM data_imports WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM text_extractions WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM uploads WHERE user_id IN (?)', [userIds]);
        await ds.query('DELETE FROM units_dynamic_central WHERE code LIKE ?', [`${run}-%`]);
        await ds.query("DELETE FROM jobs WHERE created_date >= ? AND type IN (?)", [startedAt, [CHECKSUM_JOB, CSV_IMPORT_JOB, TEXT_EXTRACT_JOB]]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await removeAnalystRole();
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

    it('needs a token and the permission upload.create', async () => {
        expect((await api().post('/uploads/files').set('x-api-key', apiKey).set(TUS)).status).toBe(401);
        expect((await create('analyst', 10)).status).toBe(403);
        expect((await api().get('/uploads').set(as('analyst'))).status).toBe(403);
        expect((await create('ana', 10)).status).toBe(201);
    });

    it('tells the client the chunk size, the threshold and the largest file of its plan', async () => {
        const answer = await api().get('/uploads/settings').set(as('ana'));
        expect(answer.status).toBe(200);
        expect(answer.body.data).toMatchObject({
            chunk_size_mb: config.UPLOADS.CHUNK_SIZE_MB, resumable_threshold_mb: config.UPLOADS.RESUMABLE_THRESHOLD_MB,
            max_file_mb: config.UPLOADS.DEFAULT_MAX_FILE_MB, endpoint: '/uploads/files', provider: 'local',
        });
    });

    it('sends a file in parts, resumes from the right offset after a cut and makes a document', async () => {
        const content = crypto.randomBytes(100);
        const created = await create('ana', content.length, { filename: 'report.pdf', filetype: 'application/pdf', name: 'My report' });
        expect(created.status).toBe(201);
        expect(created.headers.location).toMatch(/^\/uploads\/files\/[a-f0-9]{32}$/);
        const uploadId = idOf(created.headers.location);

        expect((await patch('ana', uploadId, 0, content.subarray(0, 40))).status).toBe(204);
        // The connection was cut: the client asks where it is
        const asked = await head('ana', uploadId);
        expect(asked.status).toBe(200);
        expect(asked.headers['upload-offset']).toBe('40');
        expect(asked.headers['upload-length']).toBe('100');

        // A part that starts in the wrong place is refused without changing anything
        expect((await patch('ana', uploadId, 10, content.subarray(10, 50))).status).toBe(409);

        const progress = await eventually(() => rowOf(uploadId), row => row.bytes_received === 40);
        expect(progress).toMatchObject({ bytes_received: 40, status: 'active', size: 100 });
        const listed = await api().get('/uploads').set(as('ana'));
        expect(listed.body.data.find((item: any) => item.upload_id === uploadId)).toMatchObject({ percent: 40, status: 'active', name: 'report.pdf' });

        expect((await patch('ana', uploadId, 40, content.subarray(40))).status).toBe(204);
        const finished = await rowOf(uploadId);
        expect(finished).toMatchObject({ status: 'complete', bytes_received: 100, target: 'document', checksum: null });
        expect(finished.completed_at).not.toBeNull();

        // The document points to the file; nothing was copied
        const ds = await Database.getInstance();
        const document = await ds.getRepository(Document).findOneByOrFail({ id: Number(finished.target_id) });
        expect(document).toMatchObject({ title: 'My report', file_name: finished.storage_key, extension: 'pdf', type: 'DOC', user_id: ids.ana });
        expect(fs.readFileSync(path.resolve(__dirname, '../..', STORAGE_DIR, finished.storage_key))).toEqual(content);

        // Without an announced checksum a job of the queue computes it
        await runJob(CHECKSUM_JOB, { uploadId });
        expect((await rowOf(uploadId)).checksum).toBe(`sha256:${sha256(content)}`);

        // Downloads with Range
        const whole = await api().get(`/document/file?id=${document.id}`).set(as('ana')).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', c => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
        expect(whole.status).toBe(200);
        expect(whole.headers['accept-ranges']).toBe('bytes');
        expect(whole.body.equals(content)).toBe(true);
        const partial = await api().get(`/document/file?id=${document.id}`).set(as('ana')).set('Range', 'bytes=10-19').buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', c => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
        expect(partial.status).toBe(206);
        expect(partial.headers['content-range']).toBe('bytes 10-19/100');
        expect(partial.body.equals(content.subarray(10, 20))).toBe(true);
        const beyond = await api().get(`/document/file?id=${document.id}`).set(as('ana')).set('Range', 'bytes=100-');
        expect(beyond.status).toBe(416);
        expect(beyond.headers['content-range']).toBe('bytes */100');

        // Another user cannot read or continue it
        expect((await api().get(`/document/file?id=${document.id}`).set(as('bob'))).status).toBe(403);
        expect((await head('bob', uploadId)).status).toBe(404);
    });

    it('gives a signed address that works without a token until it expires, and refuses an altered or expired one', async () => {
        const content = Buffer.from('signed download content');
        const uploadId = await uploadWhole('ana', content, { filename: 'note.txt', filetype: 'text/plain' });
        const row = await rowOf(uploadId);

        // The permission of the document applies when the address is asked
        expect((await api().get(`/document/signed_url?id=${row.target_id}`).set(as('bob'))).status).toBe(403);
        expect((await api().get('/document/signed_url?id=99999999').set(as('ana'))).status).toBe(404);
        const link = await api().get(`/document/signed_url?id=${row.target_id}`).set(as('ana'));
        expect(link.status).toBe(200);
        const url = new URL(link.body.data.url);
        expect(url.pathname).toMatch(/^\/document\/signed\/.+\..+$/);
        expect(new Date(link.body.data.expires_at).getTime()).toBeGreaterThan(Date.now());

        // No JWT and no API key
        const open = await api().get(url.pathname);
        expect(open.status).toBe(200);
        expect(open.text).toBe('signed download content');
        const ranged = await api().get(url.pathname).set('Range', 'bytes=7-14');
        expect(ranged.status).toBe(206);
        expect(ranged.text).toBe('download');

        const token = url.pathname.split('/').pop()!;
        const altered = await api().get(`/document/signed/${token.slice(0, -2)}${token.endsWith('aa') ? 'bb' : 'aa'}`);
        expect(altered.status).toBe(403);
        expect(altered.body.info).toContain('not valid');
        const expired = createSignedDownload(Number(row.target_id), 15, new Date(Date.now() - 3600_000)).token;
        const old = await api().get(`/document/signed/${expired}`);
        expect(old.status).toBe(403);
        expect(old.body.info).toContain('expired');
        const gone = createSignedDownload(99999999, 15).token;
        expect((await api().get(`/document/signed/${gone}`)).status).toBe(404);
    });

    it('verifies the checksum of each part (tus extension) and refuses a wrong one', async () => {
        const content = crypto.randomBytes(60);
        const uploadId = idOf((await create('ana', 60)).headers.location);
        const digest = (data: Buffer) => `sha256 ${crypto.createHash('sha256').update(data).digest('base64')}`;
        const wrong = await patch('ana', uploadId, 0, content.subarray(0, 30)).set('Upload-Checksum', digest(Buffer.from('another content')));
        expect(wrong.status).toBe(460);
        expect((await head('ana', uploadId)).headers['upload-offset']).toBe('0');
        const right = await patch('ana', uploadId, 0, content.subarray(0, 30)).set('Upload-Checksum', digest(content.subarray(0, 30)));
        expect(right.status).toBe(204);
        expect((await head('ana', uploadId)).headers['upload-offset']).toBe('30');
    });

    it('verifies the checksum of the whole file when the client announces it', async () => {
        const content = crypto.randomBytes(50);
        const good = await uploadWhole('ana', content, { filename: 'ok.bin', checksum: `sha256:${sha256(content)}` });
        expect(await rowOf(good)).toMatchObject({ status: 'complete', checksum: `sha256:${sha256(content)}` });

        // Announced one thing, sent another: the file is discarded
        const created = await create('ana', content.length, { filename: 'bad.bin', checksum: `sha256:${sha256(Buffer.from('not this'))}` });
        const badId = idOf(created.headers.location);
        const last = await patch('ana', badId, 0, content);
        expect(last.status).toBe(460);
        const bad = await rowOf(badId);
        expect(bad).toMatchObject({ status: 'canceled', target_id: null });
        expect(bad.error_message).toContain('checksum');
        expect(fs.existsSync(path.resolve(__dirname, '../..', STORAGE_DIR, bad.storage_key))).toBe(false);
        const ds = await Database.getInstance();
        expect(await ds.getRepository(Document).countBy({ file_name: bad.storage_key })).toBe(0);

        // A checksum that is not sha256:<hex> is refused at the creation
        expect((await create('ana', 10, { filename: 'x', checksum: 'md5:abc' })).status).toBe(400);
    });

    it('refuses an upload larger than the limit of the plan, at the creation and on every part', async () => {
        const megabyte = 1024 * 1024;
        await setPlanLimit(2);
        try {
            expect((await api().get('/uploads/settings').set(as('ana'))).body.data.max_file_mb).toBe(2);
            const tooBig = await create('ana', 2 * megabyte + 1);
            expect(tooBig.status).toBe(413);
            const fits = await create('ana', megabyte + 1, { filename: 'fits.bin' });
            expect(fits.status).toBe(201);
            const uploadId = idOf(fits.headers.location);
            expect((await patch('ana', uploadId, 0, Buffer.alloc(1000))).status).toBe(204);

            // The plan was lowered while the upload was open: the next part is refused
            await setPlanLimit(1);
            expect((await patch('ana', uploadId, 1000, Buffer.alloc(1000))).status).toBe(413);
            // asking where it is still works
            expect((await head('ana', uploadId)).status).toBe(200);

            // A plan limit of 0 allows no upload
            await setPlanLimit(0);
            expect((await create('ana', 1)).status).toBe(413);
        } finally {
            await setPlanLimit(null);
        }
        expect((await create('ana', 1)).status).toBe(201);
    });

    it('refuses a part that did not come as raw bytes, and never as a fault of the server', async () => {
        const part = (type: string) => api().patch(`/uploads/files/${'0'.repeat(32)}`).set({ ...as('ana'), 'Tus-Resumable': '1.0.0', 'Upload-Offset': '0', 'Content-Type': type });
        const json = await part('application/json').send('{}');
        expect(json.status).toBe(415);
        expect(json.text).toContain('application/offset+octet-stream');
        expect((await part('application/offset+octet-stream').send(Buffer.from('abc'))).status).toBe(404);
    });

    it('asks for the length at the creation and refuses a target nobody registered', async () => {
        const deferred = await api().post('/uploads/files').set(as('ana')).set(TUS).set('Upload-Defer-Length', '1').set('Upload-Metadata', metadataOf({ filename: 'x' }));
        expect(deferred.status).toBe(400);
        expect((await create('ana', 10, { filename: 'x', target: 'nobody' })).status).toBe(400);
        expect((await api().post('/uploads/files').set(as('ana')).set(TUS).set('Upload-Length', '0').set('Upload-Metadata', metadataOf({ filename: 'x' }))).status).toBe(400);
    });

    it('lets the user pause, resume and cancel its uploads, and only its own', async () => {
        const uploadId = idOf((await create('ana', 20, { filename: 'pausable.bin' })).headers.location);
        const row = await rowOf(uploadId);

        expect((await api().post(`/uploads/${row.id}/pause`).set(as('bob'))).status).toBe(404);
        const paused = await api().post(`/uploads/${row.id}/pause`).set(as('ana'));
        expect(paused.status).toBe(200);
        expect(paused.body.data.status).toBe('paused');
        // A paused upload takes no parts
        expect((await patch('ana', uploadId, 0, Buffer.alloc(10))).status).toBe(423);
        expect((await head('ana', uploadId)).status).toBe(423);

        const before = (await rowOf(uploadId)).expires_at.getTime();
        await sleep(1100);
        const resumed = await api().post(`/uploads/${row.id}/resume`).set(as('ana'));
        expect(resumed.status).toBe(200);
        expect(resumed.body.data).toMatchObject({ status: 'active', upload_url: `/uploads/files/${uploadId}` });
        expect((await rowOf(uploadId)).expires_at.getTime()).toBeGreaterThan(before);
        expect((await patch('ana', uploadId, 0, Buffer.alloc(10))).status).toBe(204);

        const progress = await api().get(`/uploads/${row.id}`).set(as('ana'));
        expect(progress.status).toBe(200);
        expect((await api().get(`/uploads/${row.id}`).set(as('bob'))).status).toBe(404);
        expect((await api().get('/uploads/not-a-number').set(as('ana'))).status).toBe(400);

        const canceled = await api().post(`/uploads/${row.id}/cancel`).set(as('ana'));
        expect(canceled.status).toBe(200);
        expect(canceled.body.data.status).toBe('canceled');
        expect(fs.existsSync(path.resolve(__dirname, '../..', STORAGE_DIR, row.storage_key))).toBe(false);
        // Canceled twice is fine; resumed or paused after it is not
        expect((await api().post(`/uploads/${row.id}/cancel`).set(as('ana'))).status).toBe(200);
        expect((await api().post(`/uploads/${row.id}/resume`).set(as('ana'))).status).toBe(409);
        expect((await api().post(`/uploads/${row.id}/pause`).set(as('ana'))).status).toBe(409);
        expect((await patch('ana', uploadId, 10, Buffer.alloc(10))).status).toBe(410);

        // A finished upload can never be canceled (its file is a document now)
        const doneId = await uploadWhole('ana', Buffer.from('finished'), { filename: 'done.txt' });
        const done = await rowOf(doneId);
        const refused = await api().post(`/uploads/${done.id}/cancel`).set(as('ana'));
        expect(refused.status).toBe(409);
        expect(fs.existsSync(path.resolve(__dirname, '../..', STORAGE_DIR, done.storage_key))).toBe(true);
    });

    it('lets a client ask about a finished upload (its offset is its size) but never send to it', async () => {
        const content = Buffer.from('all there');
        const uploadId = await uploadWhole('ana', content, { filename: 'there.txt' });
        const asked = await head('ana', uploadId);
        expect(asked.status).toBe(200);
        expect(asked.headers['upload-offset']).toBe(String(content.length));
        expect((await patch('ana', uploadId, content.length, Buffer.from('more'))).status).toBe(410);
    });

    it('shows the uploads of everybody to the admin role, and only its own to a client', async () => {
        const uploadId = await uploadWhole('ana', Buffer.from('seen by the admin'), { filename: 'seen.txt' });
        const row = await rowOf(uploadId);
        expect((await api().get(`/uploads/${row.id}`).set(as('boss'))).status).toBe(200);
        expect((await api().get(`/uploads/${row.id}`).set(as('bob'))).status).toBe(404);
        const bossList = await api().get('/uploads?size=200').set(as('boss'));
        expect(bossList.body.data.some((item: any) => item.upload_id === uploadId)).toBe(true);
        // The admin sees them, but continues only what it started
        expect((await head('boss', uploadId)).status).toBe(404);
    });

    it('verifies a part with a checksum only when it is small: at most twice the chunk size, and with its size declared', async () => {
        const original = config.UPLOADS.CHUNK_SIZE_MB;
        config.UPLOADS.CHUNK_SIZE_MB = 0.001;
        try {
            const uploadId = idOf((await create('ana', 5000)).headers.location);
            const big = Buffer.alloc(3000);
            const digest = (data: Buffer, algorithm: string) => `sha256 ${crypto.createHash('sha256').update(data).digest('base64')}`.replace('sha256', algorithm);
            const tooBig = await patch('ana', uploadId, 0, big).set('Upload-Checksum', digest(big, 'sha256'));
            expect(tooBig.status).toBe(413);
            expect(tooBig.text).toContain('2 x UPLOADS.CHUNK_SIZE_MB');
            const unknown = await patch('ana', uploadId, 0, big.subarray(0, 100)).set('Upload-Checksum', 'crc32 AAAA');
            expect(unknown.status).toBe(400);
            expect((await patch('ana', uploadId, 0, big.subarray(0, 100)).set('Upload-Checksum', 'sha256')).status).toBe(400);
            // A part without Content-Length (chunked transfer) has no size to trust
            const server = app.listen(0);
            try {
                const { port } = server.address() as import('net').AddressInfo;
                const status = await new Promise<number>((resolve, reject) => {
                    const call = http.request({ port, method: 'PATCH', path: `/uploads/files/${uploadId}`, headers: { ...as('ana'), ...TUS, 'Content-Type': PART, 'Upload-Offset': '0', 'Upload-Checksum': digest(big, 'sha256'), 'Transfer-Encoding': 'chunked' } },
                        response => { response.resume(); resolve(response.statusCode ?? 0); });
                    call.on('error', reject);
                    call.write(big.subarray(0, 50));
                    call.end();
                });
                expect(status).toBe(413);
            } finally {
                server.close();
            }
            // Every algorithm of the extension works
            for (const algorithm of ['sha1', 'sha384', 'sha512', 'md5']) {
                const part = Buffer.from(algorithm);
                const value = crypto.createHash(algorithm).update(part).digest('base64');
                const offset = Number((await head('ana', uploadId)).headers['upload-offset']);
                expect((await patch('ana', uploadId, offset, part).set('Upload-Checksum', `${algorithm} ${value}`)).status).toBe(204);
            }
        } finally {
            config.UPLOADS.CHUNK_SIZE_MB = original;
        }
    });
    it('gives the document the data the client sent with the upload', async () => {
        const uploadId = await uploadWhole('ana', Buffer.from('a picture'), {
            filename: 'face.png', filetype: 'image/png', name: 'My face', action_type: 'PROFILE_PICTURE', id_for_table: '7', table: 'USERS', description: 'A profile picture',
        });
        const ds = await Database.getInstance();
        const document = await ds.getRepository(Document).findOneByOrFail({ id: Number((await rowOf(uploadId)).target_id) });
        expect(document).toMatchObject({ title: 'My face', action_type: 'PROFILE_PICTURE', id_for_table: 7, table: 'USERS', description: 'A profile picture', type: 'IMG', extension: 'png' });
        // What is not valid becomes the default
        const other = await uploadWhole('ana', Buffer.from('x'), { filename: 'x.bin', action_type: 'NOT_A_TYPE', id_for_table: '-3' });
        expect(await ds.getRepository(Document).findOneByOrFail({ id: Number((await rowOf(other)).target_id) })).toMatchObject({ action_type: 'GENERAL_GALLERY', id_for_table: 0, table: 'GENERAL', description: '', type: 'OTHER' });
    });

    it('answers the CORS of tus like the rest of the API: the allowed origins only', async () => {
        const allowed = config.SERVER.CORS.ALLOWED_ORIGINS[0];
        const known = await create('ana', 10).set('Origin', allowed);
        expect(known.status).toBe(201);
        expect(known.headers['access-control-allow-origin']).toBe(allowed);
        expect(known.headers['access-control-expose-headers']).toContain('Upload-Offset');
        const unknown = await create('ana', 10).set('Origin', 'http://evil.example');
        expect(unknown.headers['access-control-allow-origin']).toBeUndefined();
        // The preflight of a browser: the tus headers are allowed
        const preflight = await api().options('/uploads/files').set('Origin', allowed).set('Access-Control-Request-Method', 'PATCH');
        expect(preflight.status).toBe(204);
        expect(preflight.headers['access-control-allow-headers']).toContain('Upload-Offset');
        expect(preflight.headers['access-control-allow-headers']).toContain('Range');
    });

    it('saves a batch with the function of the application when the importer has one, and rejects a bad id of an upload', async () => {
        const batches: Array<Record<string, unknown>[]> = [];
        registerCsvImporter({
            name: 'custom-save', columns: [{ field: 'n', header: 'n', required: true }],
            saveBatch: async (rows) => { batches.push(rows); },
        });
        const uploadId = await uploadWhole('ana', Buffer.from('n\n1\n2\n3'), { filename: 'n.csv' });
        const row = await rowOf(uploadId);
        const queued = await api().post('/imports').set(as('ana')).send({ importer: 'custom-save', upload_id: row.id });
        await runJob(CSV_IMPORT_JOB, { importId: queued.body.data.id, tenantId: null });
        expect(batches).toEqual([[{ n: '1' }, { n: '2' }, { n: '3' }]]);
        expect((await api().get(`/imports/${queued.body.data.id}`).set(as('ana'))).body.data).toMatchObject({ status: 'completed', imported_rows: 3, failed_rows: 0 });
        expect((await api().post('/uploads/abc/pause').set(as('ana'))).status).toBe(400);
        // 3.1.17: the id tus gave the upload names it too
        const byTusId = await api().post('/imports').set(as('ana')).send({ importer: 'custom-save', upload_id: uploadId });
        expect(byTusId.status).toBe(200);
        await runJob(CSV_IMPORT_JOB, { importId: byTusId.body.data.id, tenantId: null });
        expect(batches).toHaveLength(2);
        // The importer was removed from the application after the import was queued
        const ds = await Database.getInstance();
        const orphan = await api().post('/imports').set(as('ana')).send({ importer: 'custom-save', upload_id: row.id });
        await ds.query("UPDATE data_imports SET importer = 'gone' WHERE id = ?", [orphan.body.data.id]);
        await runJob(CSV_IMPORT_JOB, { importId: orphan.body.data.id, tenantId: null });
        expect((await api().get(`/imports/${orphan.body.data.id}`).set(as('ana'))).body.data).toMatchObject({ status: 'failed', error: expect.stringContaining('not registered') });
    });

    it('exports and erases what the module keeps about a user (privacy)', async () => {
        const ds = await Database.getInstance();
        const doneId = await uploadWhole('bob', Buffer.from('bob file'), { filename: 'bob.txt' });
        const done = path.resolve(__dirname, '../..', STORAGE_DIR, (await rowOf(doneId)).storage_key);
        expect(fs.existsSync(done)).toBe(true);
        const openId = idOf((await create('bob', 40, { filename: 'bob-open.bin' })).headers.location);
        await patch('bob', openId, 0, Buffer.alloc(10));
        const open = await rowOf(openId);
        const absolute = path.resolve(__dirname, '../..', STORAGE_DIR, open.storage_key);
        expect(fs.existsSync(absolute)).toBe(true);

        const exported: any = await ds.transaction(manager => uploadPrivacyHandler.export!({ userId: ids.bob, manager }));
        expect(exported.uploads.map((item: any) => item.upload_id)).toEqual(expect.arrayContaining([doneId, openId]));
        expect(exported).toHaveProperty('imports');
        expect(exported).toHaveProperty('extractions');

        const afterCommit: Array<() => Promise<void>> = [];
        await ds.transaction(manager => uploadPrivacyHandler.erase!({ userId: ids.bob, manager, anonymousId: 'x', afterCommit: task => { afterCommit.push(task); } }));
        expect(await ds.getRepository(Upload).countBy({ user_id: ids.bob })).toBe(0);
        // The files go after the commit: the finished one too, not only the pieces of what was never finished; a failure is logged, never thrown
        for (const task of afterCommit) await task();
        expect(fs.existsSync(absolute)).toBe(false);
        expect(fs.existsSync(done)).toBe(false);
        const failing = jest.spyOn(require('@TenshiJS/uploads/TusServer'), 'deleteTusFile').mockRejectedValueOnce(new Error('storage down'));
        const again: Array<() => Promise<void>> = [];
        await ds.getRepository(Upload).save(Object.assign(new Upload(), { ...open, id: undefined, upload_id: 'f'.repeat(32), status: 'active' }));
        await ds.transaction(manager => uploadPrivacyHandler.erase!({ userId: ids.bob, manager, anonymousId: 'x', afterCommit: task => { again.push(task); } }));
        await expect(Promise.all(again.map(task => task()))).resolves.toBeDefined();
        failing.mockRestore();

        // A finished file sent inside a company is of the company (a source of its AI, its logo): it stays
        const companyId = await uploadWhole('bob', Buffer.from('company file'), { filename: 'catalog.txt' });
        const company = await rowOf(companyId);
        await ds.getRepository(Upload).update({ id: company.id }, { tenant_id: 'company-of-bob' });
        const kept = path.resolve(__dirname, '../..', STORAGE_DIR, company.storage_key);
        const third: Array<() => Promise<void>> = [];
        await ds.transaction(manager => uploadPrivacyHandler.erase!({ userId: ids.bob, manager, anonymousId: 'x', afterCommit: task => { third.push(task); } }));
        for (const task of third) await task();
        expect(await ds.getRepository(Upload).countBy({ user_id: ids.bob })).toBe(0);
        expect(fs.existsSync(kept)).toBe(true);
    });

    it('runs the cleanup of the module as a scheduled job', async () => {
        const job = uploadsModule.jobs!.find(item => item.name === 'tenshi:uploads-cleanup')!;
        expect(job.cron).toBe('*/15 * * * *');
        const uploadId = idOf((await create('ana', 50, { filename: 'by-the-job.bin' })).headers.location);
        const ds = await Database.getInstance();
        await ds.query('UPDATE uploads SET expires_at = ? WHERE upload_id = ?', [new Date(Date.now() - 60_000), uploadId]);
        expect(await job.handler()).toBeGreaterThanOrEqual(1);
        expect((await rowOf(uploadId)).status).toBe('expired');
    });
    it('ends an upload the client terminates with the DELETE of tus, and never one that is finished', async () => {
        const uploadId = idOf((await create('ana', 20, { filename: 'terminated.bin' })).headers.location);
        expect((await api().delete(`/uploads/files/${uploadId}`).set(as('ana')).set(TUS)).status).toBe(204);
        await eventually(() => rowOf(uploadId), row => row.status === 'canceled');
        expect((await rowOf(uploadId)).status).toBe('canceled');

        const doneId = await uploadWhole('ana', Buffer.from('finished'), { filename: 'kept.txt' });
        expect((await api().delete(`/uploads/files/${doneId}`).set(as('ana')).set(TUS)).status).toBe(410);
        expect((await rowOf(doneId)).status).toBe('complete');
    });

    it('lists the uploads with a filter and refuses a state that does not exist', async () => {
        const all = await api().get('/uploads?size=100').set(as('ana'));
        expect(all.status).toBe(200);
        expect(all.body.pagination).toEqual(expect.objectContaining({ page: 1 }));
        const complete = await api().get('/uploads?status=complete').set(as('ana'));
        expect(complete.body.data.length).toBeGreaterThan(0);
        expect(complete.body.data.every((item: any) => item.status === 'complete')).toBe(true);
        expect((await api().get('/uploads?status=weird').set(as('ana'))).status).toBe(400);
        // Bob sees none of Ana's; the admin sees the ones of everybody
        expect((await api().get('/uploads').set(as('bob'))).body.data).toEqual([]);
        const rootList = await api().get('/uploads?size=200').set(as('root'));
        expect(rootList.body.data.some((item: any) => item.status === 'complete')).toBe(true);
    });

    it('cleans up the abandoned uploads (their pieces and their row state) and never touches a finished one', async () => {
        const abandonedId = idOf((await create('ana', 50, { filename: 'abandoned.bin' })).headers.location);
        await patch('ana', abandonedId, 0, Buffer.alloc(20));
        const pausedId = idOf((await create('ana', 50, { filename: 'paused-abandoned.bin' })).headers.location);
        const freshId = idOf((await create('ana', 50, { filename: 'fresh.bin' })).headers.location);
        const finishedId = await uploadWhole('ana', Buffer.from('keep me'), { filename: 'keep.txt' });
        const ds = await Database.getInstance();
        const abandoned = await rowOf(abandonedId);
        const finished = await rowOf(finishedId);
        await ds.query("UPDATE uploads SET status = 'paused' WHERE upload_id = ?", [pausedId]);
        // Time is over for the first two and for the finished one (its expiry never matters)
        await ds.query('UPDATE uploads SET expires_at = ? WHERE upload_id IN (?)', [new Date(Date.now() - 60_000), [abandonedId, pausedId, finishedId]]);

        const expired = await uploadService().cleanupAbandoned(deleteTusFile);
        expect(expired).toBeGreaterThanOrEqual(2);
        expect((await rowOf(abandonedId)).status).toBe('expired');
        expect((await rowOf(pausedId)).status).toBe('expired');
        expect(fs.existsSync(path.resolve(__dirname, '../..', STORAGE_DIR, abandoned.storage_key))).toBe(false);
        expect((await rowOf(freshId)).status).toBe('active');
        expect(await rowOf(finishedId)).toMatchObject({ status: 'complete' });
        expect(fs.existsSync(path.resolve(__dirname, '../..', STORAGE_DIR, finished.storage_key))).toBe(true);

        // An expired upload cannot be continued; one whose time ran out just now is marked when it is touched
        expect((await patch('ana', abandonedId, 20, Buffer.alloc(10))).status).toBe(410);
        await ds.query('UPDATE uploads SET expires_at = ? WHERE upload_id = ?', [new Date(Date.now() - 60_000), freshId]);
        expect((await patch('ana', freshId, 0, Buffer.alloc(10))).status).toBe(410);
        expect((await rowOf(freshId)).status).toBe('expired');
    });

    it('imports a CSV as a job with progress, a report of the bad rows and saves the good ones in batches', async () => {
        registerCsvImporter({
            name: 'udc-test',
            columns: [
                { field: 'code', header: 'code', required: true, parse: text => text.startsWith(`${run}-`) ? text : (() => { throw new Error('must start with the run id'); })() },
                { field: 'name', header: 'name', aliases: ['title'], required: true },
                { field: 'description', header: 'description' },
            ],
            validate: row => (String(row.name).length > 50 ? ['name is too long'] : []),
            entity: UnitDynamicCentral,
        });
        const lines = ['Code,Title,Description',
            `${run}-a,Alpha,first`, `${run}-b,Beta,"has, a comma"`, 'wrong-code,Gamma,x', `${run}-c,,missing name`,
            `${run}-d,${'long'.repeat(20)},x`, `${run}-a,Duplicate of alpha,dup`, `${run}-e,Epsilon,last`];
        const content = Buffer.from(lines.join('\r\n'));
        const uploadId = await uploadWhole('ana', content, { filename: 'rows.csv', filetype: 'text/csv' });
        const upload = await rowOf(uploadId);

        const originalBatch = config.UPLOADS.IMPORT_BATCH_SIZE;
        config.UPLOADS.IMPORT_BATCH_SIZE = 2;
        try {
            expect((await api().get('/imports/importers').set(as('ana'))).body.data).toContain('udc-test');
            expect((await api().post('/imports').set(as('ana')).send({ importer: 'nobody', upload_id: upload.id })).status).toBe(400);
            expect((await api().post('/imports').set(as('ana')).send({ importer: 'udc-test' })).status).toBe(400);
            expect((await api().post('/imports').set(as('bob')).send({ importer: 'udc-test', upload_id: upload.id })).status).toBe(404);
            const unfinished = await rowOf(idOf((await create('ana', 10)).headers.location));
            expect((await api().post('/imports').set(as('ana')).send({ importer: 'udc-test', upload_id: unfinished.id })).status).toBe(400);

            const queued = await api().post('/imports').set(as('ana')).send({ importer: 'udc-test', upload_id: upload.id });
            expect(queued.status).toBe(200);
            expect(queued.body.data).toMatchObject({ status: 'queued', processed_rows: 0 });
            const importId = queued.body.data.id;
            const ds = await Database.getInstance();
            const job = await ds.query("SELECT payload FROM jobs WHERE type = ? AND idempotency_key = ?", [CSV_IMPORT_JOB, `${CSV_IMPORT_JOB}:${importId}`]);
            expect(job).toHaveLength(1);

            await runJob(CSV_IMPORT_JOB, { importId, tenantId: null });
            const report = await api().get(`/imports/${importId}`).set(as('ana'));
            expect(report.status).toBe(200);
            expect(report.body.data).toMatchObject({ status: 'completed', percent: 100, processed_rows: 7, imported_rows: 3, failed_rows: 4, error: null });
            expect(report.body.data.errors).toEqual([
                { line: 4, errors: ['code: must start with the run id'] },
                { line: 5, errors: ['name is required'] },
                { line: 6, errors: ['name is too long'] },
                { line: 7, errors: [expect.stringContaining('could not be saved')] },
            ]);
            const saved = await ds.getRepository(UnitDynamicCentral).find({ where: { code: Like(`${run}-%`) }, order: { code: 'ASC' } });
            expect(saved.map(item => item.code)).toEqual([`${run}-a`, `${run}-b`, `${run}-e`]);
            expect(saved[1].description).toBe('has, a comma');

            // The same job again does nothing (a retried job never saves a row twice)
            await runJob(CSV_IMPORT_JOB, { importId, tenantId: null });
            expect(await ds.getRepository(UnitDynamicCentral).countBy({ code: Like(`${run}-%`) })).toBe(3);

            const mine = await api().get('/imports').set(as('ana'));
            expect(mine.body.data.map((item: any) => item.id)).toContain(importId);
            expect((await api().get(`/imports/${importId}`).set(as('bob'))).status).toBe(404);
            expect((await api().get('/imports/abc').set(as('ana'))).status).toBe(400);
        } finally {
            config.UPLOADS.IMPORT_BATCH_SIZE = originalBatch;
        }
    });

    it('reports a CSV that cannot be imported as a whole: a missing column, an empty file, a quote that never closes', async () => {
        const ds = await Database.getInstance();
        const importWith = async (text: string) => {
            const uploadId = await uploadWhole('ana', Buffer.from(text), { filename: 'bad.csv' });
            const upload = await rowOf(uploadId);
            const queued = await api().post('/imports').set(as('ana')).send({ importer: 'udc-test', upload_id: upload.id });
            await runJob(CSV_IMPORT_JOB, { importId: queued.body.data.id, tenantId: null });
            return (await api().get(`/imports/${queued.body.data.id}`).set(as('ana'))).body.data;
        };
        expect(await importWith('code,description\nx,y')).toMatchObject({ status: 'failed', error: 'The file has no column name' });
        expect(await importWith('\n\n')).toMatchObject({ status: 'failed', error: 'The file is empty' });
        expect(await importWith(`code,name\n${run}-q,"never closed`)).toMatchObject({ status: 'failed', error: expect.stringContaining('never closed') });
        // A job whose import was left "running" by a dead process ends it as failed instead of saving twice
        const uploadId = await uploadWhole('ana', Buffer.from(`code,name\n${run}-r,R`), { filename: 'interrupted.csv' });
        const queued = await api().post('/imports').set(as('ana')).send({ importer: 'udc-test', upload_id: (await rowOf(uploadId)).id });
        await ds.query("UPDATE data_imports SET status = 'running' WHERE id = ?", [queued.body.data.id]);
        await runJob(CSV_IMPORT_JOB, { importId: queued.body.data.id, tenantId: null });
        expect((await api().get(`/imports/${queued.body.data.id}`).set(as('ana'))).body.data).toMatchObject({ status: 'failed', error: expect.stringContaining('interrupted') });
        expect(await ds.getRepository(UnitDynamicCentral).countBy({ code: `${run}-r` })).toBe(0);
        // A job for an import that does not exist fails for good (no retries)
        await expect(runJob(CSV_IMPORT_JOB, { importId: 999999999, tenantId: null })).rejects.toThrow('does not exist');
    });

    it('extracts the text of a PDF and of a DOCX as a job, and says clearly what cannot be read', async () => {
        const pdfId = await uploadWhole('ana', makePdf('Invoice number 1234'), { filename: 'invoice.pdf', filetype: 'application/pdf' });
        const docxId = await uploadWhole('ana', makeDocx(['Meeting notes', 'Decision taken']), { filename: 'notes.docx' });
        const brokenId = await uploadWhole('ana', Buffer.from('this is not a pdf'), { filename: 'broken.pdf' });
        const imageId = await uploadWhole('ana', Buffer.from('x'), { filename: 'photo.png' });

        const start = async (uploadId: string) => api().post('/extractions').set(as('ana')).send({ upload_id: (await rowOf(uploadId)).id });
        expect((await start(imageId)).status).toBe(400);
        expect((await api().post('/extractions').set(as('ana')).send({})).status).toBe(400);
        expect((await api().post('/extractions').set(as('bob')).send({ upload_id: (await rowOf(pdfId)).id })).status).toBe(404);
        const unfinished = await rowOf(idOf((await create('ana', 10)).headers.location));
        expect((await api().post('/extractions').set(as('ana')).send({ upload_id: unfinished.id })).status).toBe(400);
        // 3.1.17: the id tus gave the upload works too (a client that only made the upload knows that one), still only for its owner
        const byTusId = await api().post('/extractions').set(as('ana')).send({ upload_id: pdfId });
        expect(byTusId.status).toBe(200);
        expect(byTusId.body.data).toMatchObject({ status: 'queued', name: 'invoice.pdf' });
        expect((await api().post('/extractions').set(as('bob')).send({ upload_id: pdfId })).status).toBe(404);
        expect((await api().post('/extractions').set(as('ana')).send({ upload_id: 'bad id!' })).status).toBe(400);
        expect((await api().post('/extractions').set(as('ana')).send({ upload_id: 0 })).status).toBe(400);

        const results: Record<string, any> = {};
        for (const [name, uploadId] of [['pdf', pdfId], ['docx', docxId], ['broken', brokenId]] as const) {
            const queued = await start(uploadId);
            expect(queued.status).toBe(200);
            expect(queued.body.data).toMatchObject({ status: 'queued' });
            await runJob(TEXT_EXTRACT_JOB, { extractionId: queued.body.data.id, tenantId: null });
            results[name] = (await api().get(`/extractions/${queued.body.data.id}?text=true`).set(as('ana'))).body.data;
        }
        expect(results.pdf).toMatchObject({ status: 'completed', kind: 'pdf', pages: 1, name: 'invoice.pdf', truncated: false });
        expect(results.pdf.text).toContain('Invoice number 1234');
        expect(results.docx).toMatchObject({ status: 'completed', kind: 'docx' });
        expect(results.docx.text).toContain('Decision taken');
        expect(results.broken).toMatchObject({ status: 'failed', error: expect.stringContaining('could not be read') });

        // The list never carries the text; another user does not see it
        const listed = await api().get('/extractions').set(as('ana'));
        expect(listed.body.data.length).toBeGreaterThanOrEqual(3);
        expect(listed.body.data[0]).not.toHaveProperty('text');
        expect((await api().get(`/extractions/${results.pdf.id}`).set(as('bob'))).status).toBe(404);
        expect((await api().get('/extractions/abc').set(as('ana'))).status).toBe(400);
        // Without text unless asked
        expect((await api().get(`/extractions/${results.pdf.id}`).set(as('ana'))).body.data).not.toHaveProperty('text');
        // Running the same job again changes nothing
        await runJob(TEXT_EXTRACT_JOB, { extractionId: results.pdf.id, tenantId: null });
        await expect(runJob(TEXT_EXTRACT_JOB, { extractionId: 999999999, tenantId: null })).rejects.toThrow('does not exist');
    });

    it('cuts a long text and refuses a file that is too large to read', async () => {
        const originalChars = config.UPLOADS.EXTRACT_MAX_CHARS;
        const originalMb = config.UPLOADS.EXTRACT_MAX_MB;
        const uploadId = await uploadWhole('ana', makeDocx(['A fairly long sentence for the cut']), { filename: 'long.docx' });
        const upload = await rowOf(uploadId);
        try {
            config.UPLOADS.EXTRACT_MAX_CHARS = 10;
            const cut = await api().post('/extractions').set(as('ana')).send({ upload_id: upload.id });
            await runJob(TEXT_EXTRACT_JOB, { extractionId: cut.body.data.id, tenantId: null });
            expect((await api().get(`/extractions/${cut.body.data.id}?text=true`).set(as('ana'))).body.data).toMatchObject({ truncated: true, characters: 10, text: 'A fairly l' });

            config.UPLOADS.EXTRACT_MAX_MB = 0.00001;
            const big = await api().post('/extractions').set(as('ana')).send({ upload_id: upload.id });
            await runJob(TEXT_EXTRACT_JOB, { extractionId: big.body.data.id, tenantId: null });
            expect((await api().get(`/extractions/${big.body.data.id}`).set(as('ana'))).body.data).toMatchObject({ status: 'failed', error: expect.stringContaining('larger than') });
        } finally {
            config.UPLOADS.EXTRACT_MAX_CHARS = originalChars;
            config.UPLOADS.EXTRACT_MAX_MB = originalMb;
        }
        // A file that disappeared from the storage
        const ds = await Database.getInstance();
        const lost = await uploadWhole('ana', makeDocx(['Gone']), { filename: 'lost.docx' });
        const lostRow = await rowOf(lost);
        const queued = await api().post('/extractions').set(as('ana')).send({ upload_id: lostRow.id });
        fs.unlinkSync(path.resolve(__dirname, '../..', STORAGE_DIR, lostRow.storage_key));
        await runJob(TEXT_EXTRACT_JOB, { extractionId: queued.body.data.id, tenantId: null });
        expect((await api().get(`/extractions/${queued.body.data.id}`).set(as('ana'))).body.data).toMatchObject({ status: 'failed', error: expect.stringContaining('not in the storage') });
        expect(await ds.getRepository(Document).countBy({ user_id: In([ids.ana]) })).toBeGreaterThan(0);
    });
});
