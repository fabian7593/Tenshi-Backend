import fs from 'fs';
import path from 'path';
import { LocalDiskStorage, renameWithRetry, resolveStorageRoot, projectRoot } from '@TenshiJS/services/FileStorage/LocalDiskStorage';
import { S3Storage } from '@TenshiJS/services/FileStorage/S3Storage';
import { assertSafeKey, contentTypeOf, safeFileName } from '@TenshiJS/services/FileStorage/IFileStorage';
import { getFileStorage, setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { safeExtension } from '@TenshiJS/utils/FileUtils';
import { proofKeyOf } from '@TenshiJS/payments/ManualPaymentService';

const ROOT = path.resolve(__dirname, '../../.tmp-test/storage-unit');

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as any));
    return Buffer.concat(chunks).toString('utf8');
}

describe('file keys', () => {
    it('accepts relative paths only', () => {
        expect(assertSafeKey('a.png')).toBe('a.png');
        expect(assertSafeKey('PublicFiles/sub/a_b-c.1.txt')).toBe('PublicFiles/sub/a_b-c.1.txt');
        for (const bad of ['', '../a', 'a/../../b', '/etc/passwd', 'C:\\x', 'a\\b', 'a/./b', '.hidden', 'a//b', 'a b', 'x'.repeat(513)]) {
            expect(() => assertSafeKey(bad)).toThrow('Invalid file key');
        }
    });

    it('turns any name into a safe one', () => {
        expect(safeFileName('../../etc/passwd')).toBe('etc_passwd');
        expect(safeFileName('Mi foto (1).png')).toBe('Mi_foto_1_.png');
        expect(safeFileName('')).toBe('file');
        expect(safeFileName('ñandú.jpg')).toBe('n_andu_.jpg');
    });

    it('keeps only a safe extension of an uploaded name', () => {
        expect(safeExtension('photo.JPG')).toBe('jpg');
        expect(safeExtension('archive.tar.gz')).toBe('gz');
        expect(safeExtension('no-extension')).toBe('bin');
        expect(safeExtension('x.p/../h p')).toBe('hp');
        expect(safeExtension('dots...')).toBe('bin');
    });

    it('the key of a payment receipt is always one the storage takes (a base64url token starts with "-" one time in 64)', () => {
        const keys = Array.from({ length: 2000 }, () => proofKeyOf(7, 'receipt.png'));
        for (const key of keys) expect(assertSafeKey(key)).toBe(key);
        expect(new Set(keys).size).toBe(keys.length);
    });

    it('guesses the content type by the extension', () => {
        expect(contentTypeOf('a.PNG')).toBe('image/png');
        expect(contentTypeOf('a.pdf')).toBe('application/pdf');
        expect(contentTypeOf('a.unknown')).toBe('application/octet-stream');
    });
});

describe('LocalDiskStorage', () => {
    const storage = new LocalDiskStorage(ROOT);
    afterAll(() => fs.rmSync(ROOT, { recursive: true, force: true }));

    it('saves, reads, checks and deletes a file inside its folder', async () => {
        const saved = await storage.save('docs/report.txt', Buffer.from('hello'), { contentType: 'text/plain' });
        expect(saved).toEqual({ key: 'docs/report.txt', size: 5, contentType: 'text/plain', publicUrl: null });
        expect(fs.existsSync(path.join(ROOT, 'docs', 'report.txt'))).toBe(true);
        expect(await storage.exists('docs/report.txt')).toBe(true);

        const file = await storage.read('docs/report.txt');
        expect(file?.size).toBe(5);
        expect(file?.contentType).toBe('text/plain');
        expect(await readAll(file!.stream)).toBe('hello');

        expect(await storage.getTemporaryUrl()).toBeNull();
        expect(await storage.delete('docs/report.txt')).toBe(true);
        expect(await storage.delete('docs/report.txt')).toBe(false);
        expect(await storage.read('docs/report.txt')).toBeNull();
        expect(await storage.exists('docs/report.txt')).toBe(false);
    });

    it('never leaves its folder', async () => {
        await expect(storage.save('../escape.txt', Buffer.from('x'))).rejects.toThrow('Invalid file key');
        await expect(storage.read('../../package.json')).rejects.toThrow('Invalid file key');
        expect(fs.existsSync(path.resolve(ROOT, '..', 'escape.txt'))).toBe(false);
    });

    it('resolves FILE_STORAGE.LOCAL.PATH from the project folder', () => {
        expect(resolveStorageRoot('storage/files')).toBe(path.resolve(projectRoot(), 'storage/files'));
        expect(resolveStorageRoot('')).toBe(path.resolve(projectRoot(), 'storage/files'));
        expect(resolveStorageRoot(ROOT)).toBe(path.normalize(ROOT));
    });

    it('is the default storage of the configuration', () => {
        setFileStorage(null);
        expect(ConfigManager.getInstance().getConfig().FILE_STORAGE.PROVIDER).toBe('local');
        expect(getFileStorage().provider).toBe('local');
        setFileStorage(null);
    });
});

describe('S3Storage (AWS SDK v3)', () => {
    const sent: any[] = [];
    const client = {
        send: async (command: any) => {
            sent.push(command);
            const name = command.constructor.name;
            if (name === 'GetObjectCommand') return { Body: Buffer.from('s3 body'), ContentType: 'text/plain', ContentLength: 7 };
            if (name === 'HeadObjectCommand' && command.input.Key === 'missing.txt') throw Object.assign(new Error('NotFound'), { name: 'NotFound' });
            return {};
        },
    };
    const presign = jest.fn(async (_client: any, command: any, options: { expiresIn: number }) =>
        `https://signed.example.com/${command.input.Key}?expires=${options.expiresIn}`);
    const storage = new S3Storage({ BUCKET_NAME: 'bucket', REGION: 'us-east-2', PUBLIC_FOLDER: '/PublicFiles/', MINUTES_LIMIT_PRIVATE_FILE: 120 }, client, presign);

    beforeEach(() => { sent.length = 0; presign.mockClear(); });

    it('puts private and public objects (the public ones under PUBLIC_FOLDER)', async () => {
        const privateFile = await storage.save('doc.pdf', Buffer.from('x'));
        expect(privateFile).toEqual({ key: 'doc.pdf', size: 1, contentType: 'application/pdf', publicUrl: null });
        expect(sent[0].constructor.name).toBe('PutObjectCommand');
        expect(sent[0].input).toEqual(expect.objectContaining({ Bucket: 'bucket', Key: 'doc.pdf', ContentType: 'application/pdf' }));

        const publicFile = await storage.save('logo.png', Buffer.from('x'), { isPublic: true });
        expect(publicFile.key).toBe('PublicFiles/logo.png');
        expect(publicFile.publicUrl).toBe('https://bucket.s3.us-east-2.amazonaws.com/PublicFiles/logo.png');
    });

    it('reads, checks, deletes and signs URLs that expire', async () => {
        const file = await storage.read('doc.txt');
        expect(await readAll(file!.stream)).toBe('s3 body');
        expect(file?.size).toBe(7);
        expect(await storage.exists('missing.txt')).toBe(false);
        expect(await storage.delete('missing.txt')).toBe(false);
        expect(await storage.delete('doc.txt')).toBe(true);
        expect(sent.map(c => c.constructor.name)).toEqual(['GetObjectCommand', 'HeadObjectCommand', 'HeadObjectCommand', 'HeadObjectCommand', 'DeleteObjectCommand']);

        expect(await storage.getTemporaryUrl('doc.txt')).toBe('https://signed.example.com/doc.txt?expires=7200');
        expect(await storage.getTemporaryUrl('doc.txt', 100000)).toContain(`expires=${7 * 24 * 3600}`);
        await expect(storage.getTemporaryUrl('../x')).rejects.toThrow('Invalid file key');
    });

    it('supports S3-compatible endpoints', () => {
        const minio = new S3Storage({ BUCKET_NAME: 'b', REGION: '', ENDPOINT: 'http://localhost:9000/', FORCE_PATH_STYLE: true }, client, presign);
        expect(minio.publicUrlOf('PublicFiles/a b.png')).toBe('http://localhost:9000/b/PublicFiles/a%20b.png');
        const r2 = new S3Storage({ BUCKET_NAME: 'b', REGION: 'auto', ENDPOINT: 'https://acct.r2.example.com' }, client, presign);
        expect(r2.publicUrlOf('x.png')).toBe('https://b.acct.r2.example.com/x.png');
    });

    it('needs a bucket', () => {
        expect(() => new S3Storage({ BUCKET_NAME: '', REGION: 'x' }, client, presign)).toThrow('BUCKET_NAME');
    });
});

describe('renameWithRetry (Windows holds a new file for a moment while it is scanned)', () => {
    const busy = (code: string) => Object.assign(new Error(code), { code });

    it('tries again when the file is busy and succeeds', async () => {
        const rename = jest.fn()
            .mockRejectedValueOnce(busy('EPERM'))
            .mockRejectedValueOnce(busy('EBUSY'))
            .mockResolvedValueOnce(undefined);
        await renameWithRetry('a.tmp', 'a', rename);
        expect(rename).toHaveBeenCalledTimes(3);
        expect(rename).toHaveBeenLastCalledWith('a.tmp', 'a');
    });

    it('gives up after the last try with the error of the system', async () => {
        const rename = jest.fn().mockRejectedValue(busy('EACCES'));
        await expect(renameWithRetry('a.tmp', 'a', rename, 3)).rejects.toMatchObject({ code: 'EACCES' });
        expect(rename).toHaveBeenCalledTimes(3);
    });

    it('never repeats an error that is not about a busy file', async () => {
        const rename = jest.fn().mockRejectedValue(busy('ENOENT'));
        await expect(renameWithRetry('a.tmp', 'a', rename)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(rename).toHaveBeenCalledTimes(1);
    });
});