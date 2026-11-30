import crypto from 'crypto';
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
import { Upload } from '@TenshiJS/entity/Upload';
import { refreshFileStorageFromConfig } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { resetRateLimitForTests } from '@TenshiJS/middlewares/RateLimitMiddleware';
import { deleteTusFile, resetTusServerForTests } from '@TenshiJS/uploads/TusServer';
import { CHECKSUM_JOB, uploadService } from '@TenshiJS/uploads/UploadService';
import { createApp } from '@TenshiJS/app/App';
import { describeWithDb, newRunId } from '../support/testEnv';
import { FakeS3Server } from '../support/FakeS3Server';

/*
    Large files with S3: the same tus protocol, now through @tus/s3-store against a small S3 server of the
    tests (nothing leaves the machine): a multipart upload that is cut and resumed, the 5 MB minimum of
    a part, a wrong checksum of the whole file, the cleanup of an abandoned upload, and the downloads
    (Range through the application, a presigned address for the rest).
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const startedAt = new Date(Date.now() - 5000);
const apiKey = config.SERVER.SECRET_API_KEY;
const PASSWORD = 'Valid#Pass1';
const email = `${run}-ana@example.com`;
const TUS = { 'Tus-Resumable': '1.0.0' };
const PART = 'application/offset+octet-stream';
const MB = 1024 * 1024;

const metadataOf = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',');

describeWithDb('e2e D: large files (S3)', () => {
    const s3 = new FakeS3Server();
    let app: Express;
    let token = '';
    let userId = '';
    const api = () => request(app);
    const as = () => ({ authorization: `Bearer ${token}`, 'x-api-key': apiKey });
    const original = { provider: config.FILE_STORAGE.PROVIDER, aws: { ...config.FILE_STORAGE.AWS }, chunk: config.UPLOADS.CHUNK_SIZE_MB };

    const create = (length: number, metadata: Record<string, string> = { filename: 'big.bin' }) =>
        api().post('/uploads/files').set(as()).set(TUS).set('Upload-Length', String(length)).set('Upload-Metadata', metadataOf(metadata));
    const patch = (uploadId: string, offset: number, body: Buffer) =>
        api().patch(`/uploads/files/${uploadId}`).set(as()).set(TUS).set('Content-Type', PART).set('Upload-Offset', String(offset)).send(body);
    const head = (uploadId: string) => api().head(`/uploads/files/${uploadId}`).set(as()).set(TUS);
    const idOf = (location: string) => location.split('/').pop()!;
    const rowOf = async (uploadId: string) => (await Database.getInstance()).getRepository(Upload).findOneByOrFail({ upload_id: uploadId });
    const useS3 = () => {
        config.FILE_STORAGE.PROVIDER = 's3';
        Object.assign(config.FILE_STORAGE.AWS, {
            BUCKET_NAME: s3.bucket, REGION: 'us-east-1', ACCESS_KEY: 'fake-access-key', SECRET_ACCESS_KEY: 'fake-secret-key',
            ENDPOINT: s3.url, FORCE_PATH_STYLE: true,
        });
        refreshFileStorageFromConfig();
        resetTusServerForTests();
    };

    beforeAll(async () => {
        jest.spyOn(EmailService.prototype, 'sendEmail').mockImplementation(async () => true);
        await s3.start();
        config.UPLOADS.CHUNK_SIZE_MB = 5;
        useS3();
        app = await createApp();
        const ds = await Database.getInstance();
        const user = await ds.getRepository(User).save(Object.assign(new User(), {
            email, first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword(PASSWORD),
            role_code: config.ROLES.CLIENT_ROLE, account_status: 'active', is_active_from_email: true,
        }));
        userId = String(user.id);
        token = (await api().post('/auth/login').set('x-api-key', apiKey).send({ email, password: PASSWORD })).body.data.access_token;
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.query('DELETE FROM documents WHERE user_id = ?', [userId]);
        await ds.query('DELETE FROM uploads WHERE user_id = ?', [userId]);
        await ds.query('DELETE FROM jobs WHERE created_date >= ? AND type = ?', [startedAt, CHECKSUM_JOB]);
        await ds.getRepository(AuditLog).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.getRepository(Log).delete({ created_date: MoreThanOrEqual(startedAt) });
        await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(User).delete({ email: config.SUPER_ADMIN.USER_EMAIL, created_date: MoreThanOrEqual(startedAt) });
        config.FILE_STORAGE.PROVIDER = original.provider;
        Object.assign(config.FILE_STORAGE.AWS, original.aws);
        config.UPLOADS.CHUNK_SIZE_MB = original.chunk;
        refreshFileStorageFromConfig();
        resetTusServerForTests();
        await s3.stop();
        resetRateLimitForTests();
        await Database.closeConnection();
        jest.restoreAllMocks();
    });

    it('refuses parts under 5 MB with S3 and says so', async () => {
        config.UPLOADS.CHUNK_SIZE_MB = 3;
        try {
            const answer = await create(10);
            expect(answer.status).toBe(503);
            expect(answer.text).toContain('UPLOADS.CHUNK_SIZE_MB is 3 and must be 5 or more');
            // The settings tell the client which provider it talks to
            expect((await api().get('/uploads/settings').set(as())).body.data).toMatchObject({ provider: 's3', chunk_size_mb: 3 });
        } finally {
            config.UPLOADS.CHUNK_SIZE_MB = 5;
        }
        expect((await create(10)).status).toBe(201);
    });

    it('sends a big file as a multipart upload, resumes it after a cut and serves it with Range', async () => {
        const content = crypto.randomBytes(12 * MB);
        const created = await create(content.length, { filename: 'video.mp4', filetype: 'video/mp4' });
        expect(created.status).toBe(201);
        const uploadId = idOf(created.headers.location);
        const key = (await rowOf(uploadId)).storage_key;

        // 3 MB are less than a part of S3: they wait in a piece that tus keeps, and are counted
        expect((await patch(uploadId, 0, content.subarray(0, 3 * MB))).status).toBe(204);
        expect((await head(uploadId)).headers['upload-offset']).toBe(String(3 * MB));
        expect(s3.uploads.size).toBeGreaterThan(0);
        expect((await rowOf(uploadId)).bytes_received).toBe(3 * MB);

        // The rest goes in parts of 5 MB
        expect((await patch(uploadId, 3 * MB, content.subarray(3 * MB))).status).toBe(204);
        const row = await rowOf(uploadId);
        expect(row).toMatchObject({ status: 'complete', bytes_received: 12 * MB, content_type: 'video/mp4' });
        expect(s3.get(key)!.equals(content)).toBe(true);

        // Range: through the application, with S3 asked for those bytes only
        const requestsBefore = s3.requests.length;
        const partial = await api().get(`/document/file?id=${row.target_id}`).set(as()).set('Range', 'bytes=1000-1999').buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', c => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
        expect(partial.status).toBe(206);
        expect(partial.headers['content-range']).toBe(`bytes 1000-1999/${12 * MB}`);
        expect(partial.headers['content-type']).toBe('video/mp4');
        expect(partial.body.equals(content.subarray(1000, 2000))).toBe(true);
        expect(s3.requests.slice(requestsBefore).some(line => line.startsWith('GET /') && line.includes(key))).toBe(true);
        const beyond = await api().get(`/document/file?id=${row.target_id}`).set(as()).set('Range', `bytes=${12 * MB}-`);
        expect(beyond.status).toBe(416);
        expect(beyond.headers['content-range']).toBe(`bytes */${12 * MB}`);

        // No Range: the client is sent to a presigned address of S3, and a signed address is the same presigned one
        const redirect = await api().get(`/document/file?id=${row.target_id}`).set(as()).redirects(0);
        expect(redirect.status).toBe(302);
        expect(redirect.headers.location).toContain(s3.url);
        expect(redirect.headers.location).toContain('X-Amz-Signature');
        const link = await api().get(`/document/signed_url?id=${row.target_id}`).set(as());
        expect(link.body.data.url).toContain('X-Amz-Signature');
        expect(link.body.data.url).toContain(s3.url);
    });

    it('discards a file whose checksum is not the announced one, also in S3', async () => {
        const content = crypto.randomBytes(2000);
        const wrong = `sha256:${crypto.createHash('sha256').update('another').digest('hex')}`;
        const created = await create(content.length, { filename: 'bad.bin', checksum: wrong });
        const uploadId = idOf(created.headers.location);
        const key = (await rowOf(uploadId)).storage_key;
        expect((await patch(uploadId, 0, content)).status).toBe(460);
        expect(await rowOf(uploadId)).toMatchObject({ status: 'canceled' });
        expect(s3.get(key)).toBeNull();

        const right = await create(content.length, { filename: 'good.bin', checksum: crypto.createHash('sha256').update(content).digest('hex') });
        const rightId = idOf(right.headers.location);
        expect((await patch(rightId, 0, content)).status).toBe(204);
        expect(await rowOf(rightId)).toMatchObject({ status: 'complete', checksum: `sha256:${crypto.createHash('sha256').update(content).digest('hex')}` });
    });

    it('cleans up an abandoned upload: the piece and the multipart upload are deleted in S3', async () => {
        const created = await create(8 * MB, { filename: 'abandoned.bin' });
        const uploadId = idOf(created.headers.location);
        const key = (await rowOf(uploadId)).storage_key;
        expect((await patch(uploadId, 0, crypto.randomBytes(2 * MB))).status).toBe(204);
        expect([...s3.objects.keys()].some(name => name.startsWith(key))).toBe(true);

        const ds = await Database.getInstance();
        await ds.query('UPDATE uploads SET expires_at = ? WHERE upload_id = ?', [new Date(Date.now() - 60_000), uploadId]);
        expect(await uploadService().cleanupAbandoned(deleteTusFile)).toBeGreaterThanOrEqual(1);
        expect((await rowOf(uploadId)).status).toBe('expired');
        expect([...s3.objects.keys()].some(name => name.startsWith(key))).toBe(false);
        expect([...s3.uploads.values()].some(upload => upload.key === key)).toBe(false);
    });
});
