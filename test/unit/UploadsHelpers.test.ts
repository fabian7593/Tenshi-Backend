import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import express from 'express';
import request from 'supertest';
import ConfigManager, { normalizeUploadsConfig } from '@TenshiJS/config/ConfigManager';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { LocalDiskStorage } from '@TenshiJS/services/FileStorage/LocalDiskStorage';
import { S3Storage } from '@TenshiJS/services/FileStorage/S3Storage';
import { IFileStorage } from '@TenshiJS/services/FileStorage/IFileStorage';
import { setFileStorage } from '@TenshiJS/services/FileStorage/FileStorageFactory';
import { decideRange, sendStoredFile } from '@TenshiJS/uploads/RangeResponse';
import { createSignedDownload, verifySignedDownload } from '@TenshiJS/uploads/SignedDownloads';
import { chunkSizeBytes, maxFileBytesOf, uploadOwnerOf, uploadsProblems } from '@TenshiJS/uploads/UploadSettings';
import { clearUploadTargets, DEFAULT_UPLOAD_TARGET, hasUploadTarget, registerUploadTarget, uploadTarget } from '@TenshiJS/uploads/UploadTargets';
import { computeChecksum, normalizeChecksum, uploadIdOf, UploadError } from '@TenshiJS/uploads/UploadService';
import { CsvFormatError, CsvParser, readCsvRecords } from '@TenshiJS/imports/CsvParser';
import { clearCsvImporters, csvImporterNames, getCsvImporter, registerCsvImporter } from '@TenshiJS/imports/CsvImporters';
import { buildRow, mapHeader } from '@TenshiJS/imports/ImportService';
import { setTenancyModeForTests } from '@TenshiJS/tenancy/Tenancy';
import { runWithTenant } from '@TenshiJS/tenancy/TenantContext';
import { Upload } from '@TenshiJS/entity/Upload';
import { DataImport } from '@TenshiJS/entity/DataImport';
import { TextExtraction } from '@TenshiJS/entity/TextExtraction';
import { extractionToResponse, importToResponse, percentOf, uploadToResponse } from '@TenshiJS/builtin/uploads/dtos/UploadDTO';
import { documentTypeOf } from '@TenshiJS/builtin/uploads/targets/DocumentTarget';
import { parsePlanBody } from '@TenshiJS/builtin/billing/validations/PlanValidations';
import '@index/appModules';

const config = ConfigManager.getInstance().getConfig();
const TMP = path.resolve(__dirname, '../../.tmp-test/uploads-unit');

afterAll(() => fs.rmSync(TMP, { recursive: true, force: true }));

describe('UPLOADS configuration', () => {
    it('fills every key with its default', () => {
        expect(normalizeUploadsConfig(undefined)).toEqual({
            CHUNK_SIZE_MB: 8, RESUMABLE_THRESHOLD_MB: 10, DEFAULT_MAX_FILE_MB: 1024, EXPIRATION_HOURS: 24, SIGNED_URL_MINUTES: 15,
            SIGNING_SECRET: '', IMPORT_BATCH_SIZE: 500, IMPORT_MAX_ERRORS: 500, IMPORT_PREVIEW_ROWS: 1000, EXTRACT_MAX_MB: 50, EXTRACT_MAX_CHARS: 2000000,
        });
    });

    it('keeps good values and replaces the wrong ones', () => {
        const normalized = normalizeUploadsConfig({ CHUNK_SIZE_MB: 16, RESUMABLE_THRESHOLD_MB: 0, DEFAULT_MAX_FILE_MB: -5, IMPORT_BATCH_SIZE: 0.2, SIGNING_SECRET: 7, IMPORT_MAX_ERRORS: 3.9 });
        expect(normalized).toMatchObject({ CHUNK_SIZE_MB: 16, RESUMABLE_THRESHOLD_MB: 0, DEFAULT_MAX_FILE_MB: 1024, IMPORT_BATCH_SIZE: 1, SIGNING_SECRET: '', IMPORT_MAX_ERRORS: 3 });
    });

    it('refuses parts under 5 MB with S3, and only with S3', () => {
        const s3 = { ...config, FILE_STORAGE: { ...config.FILE_STORAGE, PROVIDER: 's3' as const }, UPLOADS: { ...config.UPLOADS, CHUNK_SIZE_MB: 4 } };
        expect(uploadsProblems(s3)[0]).toContain('must be 5 or more');
        expect(uploadsProblems({ ...s3, UPLOADS: { ...s3.UPLOADS, CHUNK_SIZE_MB: 5 } })).toEqual([]);
        expect(uploadsProblems({ ...s3, FILE_STORAGE: { ...s3.FILE_STORAGE, PROVIDER: 'local' as const } })).toEqual([]);
    });

    it('stops a configuration with parts under 5 MB with S3 through the rules of the modules (start and hot reload)', () => {
        const bad = { ...config, FILE_STORAGE: { ...config.FILE_STORAGE, PROVIDER: 's3' as const }, UPLOADS: { ...config.UPLOADS, CHUNK_SIZE_MB: 1 } };
        expect(moduleRegistry.problems(bad as any).join(' ')).toContain('UPLOADS.CHUNK_SIZE_MB');
        // The module off: its settings are not checked
        expect(moduleRegistry.problems({ ...bad, MODULES: { ...bad.MODULES, uploads: false } } as any).join(' ')).not.toContain('UPLOADS.CHUNK_SIZE_MB');
        expect(moduleRegistry.problems(config)).toEqual([]);
    });

    it('turns the chunk size into bytes', () => {
        expect(chunkSizeBytes({ ...config, UPLOADS: { ...config.UPLOADS, CHUNK_SIZE_MB: 5 } })).toBe(5 * 1024 * 1024);
        expect(chunkSizeBytes()).toBe(config.UPLOADS.CHUNK_SIZE_MB * 1024 * 1024);
    });

    it('the file limit of an owner without a plan limit is UPLOADS.DEFAULT_MAX_FILE_MB', async () => {
        const original = config.UPLOADS.DEFAULT_MAX_FILE_MB;
        config.UPLOADS.DEFAULT_MAX_FILE_MB = 3;
        try {
            expect(await maxFileBytesOf('nobody')).toBe(3 * 1024 * 1024);
        } finally {
            config.UPLOADS.DEFAULT_MAX_FILE_MB = original;
        }
    });

    it('the owner of an upload is the user, or the organization in multi-tenant mode', () => {
        expect(uploadOwnerOf('u1')).toEqual({ ownerId: 'u1', tenantId: null });
        setTenancyModeForTests('multi');
        try {
            expect(runWithTenant('org-1', () => uploadOwnerOf('u1'))).toEqual({ ownerId: 'org-1', tenantId: 'org-1' });
            expect(() => runWithTenant(null, () => uploadOwnerOf('u1'))).toThrow('belong to an organization');
        } finally {
            setTenancyModeForTests(null);
        }
    });
});

describe('decideRange', () => {
    it('serves the whole file without a Range header, or with one it does not understand', () => {
        for (const header of [undefined, '', 'items=0-5', 'bytes=0-1,5-6', 'bytes=abc', 'bytes=-', 'bytes=5-2']) {
            expect(decideRange(header, 100)).toEqual({ kind: 'whole' });
        }
    });

    it('reads closed, open and suffix ranges, cutting the end at the size', () => {
        expect(decideRange('bytes=0-9', 100)).toEqual({ kind: 'partial', range: { start: 0, end: 9 } });
        expect(decideRange('bytes=90-', 100)).toEqual({ kind: 'partial', range: { start: 90, end: 99 } });
        expect(decideRange('bytes=90-500', 100)).toEqual({ kind: 'partial', range: { start: 90, end: 99 } });
        expect(decideRange('bytes=-10', 100)).toEqual({ kind: 'partial', range: { start: 90, end: 99 } });
        expect(decideRange('bytes=-500', 100)).toEqual({ kind: 'partial', range: { start: 0, end: 99 } });
    });

    it('says a range beyond the end, or of nothing, cannot be satisfied', () => {
        expect(decideRange('bytes=100-', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(decideRange('bytes=500-600', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(decideRange('bytes=-0', 100)).toEqual({ kind: 'unsatisfiable' });
        expect(decideRange('bytes=-5', 0)).toEqual({ kind: 'unsatisfiable' });
    });
});

describe('sendStoredFile', () => {
    const content = Buffer.from('0123456789abcdefghij');
    const storage = new LocalDiskStorage(path.join(TMP, 'range'));
    let app: express.Express;

    beforeAll(async () => {
        await storage.save('docs/numbers.txt', content, { contentType: 'text/plain' });
        app = express();
        app.all('/file', async (req, res) => {
            const sent = await sendStoredFile(req, res, { storage, key: 'docs/numbers.txt', downloadName: 'my file (1).txt' });
            if (!sent) res.status(404).end();
        });
        app.get('/missing', async (req, res) => {
            const sent = await sendStoredFile(req, res, { storage, key: 'docs/none.txt', downloadName: 'none.txt' });
            if (!sent) res.status(404).end();
        });
        app.get('/vanished', async (req, res) => {
            // The file is deleted between the stat and the read
            const racing: IFileStorage = { ...storage, stat: async () => ({ size: 5, contentType: 'text/plain' }), read: async () => null } as any;
            const sent = await sendStoredFile(req, res, { storage: racing, key: 'docs/numbers.txt', downloadName: 'x.txt' });
            if (!sent) res.end();
        });
    });

    it('answers 200 with the whole file and says it accepts ranges', async () => {
        const answer = await request(app).get('/file').buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', c => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
        expect(answer.status).toBe(200);
        expect(answer.body.equals(content)).toBe(true);
        expect(answer.headers['accept-ranges']).toBe('bytes');
        expect(answer.headers['content-length']).toBe('20');
        expect(answer.headers['content-disposition']).toBe('attachment; filename="my_file_1_.txt"; filename*=UTF-8\'\'my%20file%20%281%29.txt');
        expect(answer.headers['x-content-type-options']).toBe('nosniff');
    });

    it('answers 206 with Content-Range for a range, a suffix and an open range', async () => {
        const first = await request(app).get('/file').set('Range', 'bytes=2-5').buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', c => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
        expect(first.status).toBe(206);
        expect(first.body.toString()).toBe('2345');
        expect(first.headers['content-range']).toBe('bytes 2-5/20');
        expect(first.headers['content-length']).toBe('4');

        const last = await request(app).get('/file').set('Range', 'bytes=-3').buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', c => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
        expect(last.status).toBe(206);
        expect(last.body.toString()).toBe('hij');
        expect(last.headers['content-range']).toBe('bytes 17-19/20');
    });

    it('answers 416 with the size of the file when the range starts beyond the end', async () => {
        const answer = await request(app).get('/file').set('Range', 'bytes=50-60');
        expect(answer.status).toBe(416);
        expect(answer.headers['content-range']).toBe('bytes */20');
    });

    it('answers HEAD with the headers only, also for a range', async () => {
        const whole = await request(app).head('/file');
        expect(whole.status).toBe(200);
        expect(whole.headers['content-length']).toBe('20');
        const part = await request(app).head('/file').set('Range', 'bytes=0-4');
        expect(part.status).toBe(206);
        expect(part.headers['content-range']).toBe('bytes 0-4/20');
    });

    it('returns false (and sends nothing) for a file that does not exist or vanished', async () => {
        expect((await request(app).get('/missing')).status).toBe(404);
        expect((await request(app).get('/vanished')).status).toBe(404);
    });
});

describe('signed downloads', () => {
    const originalSecret = config.UPLOADS.SIGNING_SECRET;
    afterEach(() => { config.UPLOADS.SIGNING_SECRET = originalSecret; });

    it('accepts a token until it expires', () => {
        const now = new Date('2026-11-28T10:00:00Z');
        const { token, expiresAt } = createSignedDownload(42, 15, now);
        expect(expiresAt.toISOString()).toBe('2026-11-28T10:15:00.000Z');
        expect(verifySignedDownload(token, new Date('2026-11-28T10:14:59Z'))).toEqual({ ok: true, download: { documentId: 42, expiresAt: expiresAt.getTime() / 1000 } });
        expect(verifySignedDownload(token, new Date('2026-11-28T10:15:00Z'))).toEqual({ ok: false, problem: 'expired' });
    });

    it('uses UPLOADS.SIGNED_URL_MINUTES when no lifetime is given', () => {
        const { expiresAt } = createSignedDownload(1, undefined, new Date('2026-11-28T10:00:00Z'));
        expect(expiresAt.getTime() - Date.parse('2026-11-28T10:00:00Z')).toBe(config.UPLOADS.SIGNED_URL_MINUTES * 60_000);
    });

    it('refuses a token whose document or expiry was changed, or that another secret signed', () => {
        const { token } = createSignedDownload(7, 10);
        const [payload, signature] = token.split('.');
        const forgedDocument = Buffer.from(Buffer.from(payload, 'base64url').toString().replace(/^7\./, '8.')).toString('base64url');
        expect(verifySignedDownload(`${forgedDocument}.${signature}`)).toEqual({ ok: false, problem: 'tampered' });
        expect(verifySignedDownload(`${payload}.${signature.slice(0, -2)}xx`)).toEqual({ ok: false, problem: 'tampered' });
        expect(verifySignedDownload(`${payload}.short`)).toEqual({ ok: false, problem: 'tampered' });
        config.UPLOADS.SIGNING_SECRET = 'another-secret-for-the-test';
        expect(verifySignedDownload(token)).toEqual({ ok: false, problem: 'tampered' });
    });

    it('refuses what is not shaped like a token', () => {
        for (const bad of ['', 'abc', 'a.b.c', '.sig', 'payload.', undefined as unknown as string]) {
            expect(verifySignedDownload(bad)).toEqual({ ok: false, problem: 'malformed' });
        }
    });

    it('refuses a token that is signed but says something else than "<document>.<expiry>"', () => {
        config.UPLOADS.SIGNING_SECRET = 'a-secret-the-test-knows';
        const signed = (text: string) => {
            const payload = Buffer.from(text).toString('base64url');
            return `${payload}.${crypto.createHmac('sha256', 'a-secret-the-test-knows').update(payload).digest('base64url')}`;
        };
        for (const text of ['only-one-field', 'abc.123', '0.123', '5.1.2', '5.notanumber', '1.5']) {
            const verdict = verifySignedDownload(signed(text));
            expect(verdict.ok).toBe(false);
        }
        expect(verifySignedDownload(signed('5.99999999999'))).toMatchObject({ ok: true, download: { documentId: 5 } });
    });
});

describe('CsvParser', () => {
    const all = (text: string, options = {}) => {
        const parser = new CsvParser(options);
        return [...parser.push(text), ...parser.finish()];
    };

    it('reads rows, with LF, CRLF and CR line ends and no final line break', () => {
        expect(all('a,b\n1,2\r\n3,4\r5,6').map(r => r.fields)).toEqual([['a', 'b'], ['1', '2'], ['3', '4'], ['5', '6']]);
    });

    it('reads quoted fields: delimiters, doubled quotes and line breaks inside', () => {
        const records = all('name,note\n"Ana, M.","say ""hi"""\n"two\nlines",x\n');
        expect(records.map(r => r.fields)).toEqual([['name', 'note'], ['Ana, M.', 'say "hi"'], ['two\nlines', 'x']]);
        // The line is where the record starts, counting the line break inside the quotes
        expect(records.map(r => r.line)).toEqual([1, 2, 3]);
    });

    it('keeps empty fields, skips blank lines and removes the BOM', () => {
        expect(all('﻿a,,c\n\n\n,,\n""\n').map(r => r.fields)).toEqual([['a', '', 'c'], ['', '', ''], ['']]);
    });

    it('is the same when the text arrives in pieces of any size', () => {
        const text = '﻿id,name\r\n1,"Ana ""A"""\r\n2,"x\r\ny"\r\n3,end';
        const whole = all(text).map(r => r.fields);
        for (const size of [1, 2, 3, 7]) {
            const parser = new CsvParser();
            const records = [];
            for (let i = 0; i < text.length; i += size) records.push(...parser.push(text.slice(i, i + size)));
            records.push(...parser.finish());
            expect(records.map(r => r.fields)).toEqual(whole);
        }
    });

    it('accepts text after a closing quote and a quote in the middle of an unquoted field', () => {
        expect(all('"abc"def,x"y').map(r => r.fields)).toEqual([['abcdef', 'x"y']]);
    });

    it('uses another delimiter, and refuses a bad one', () => {
        expect(all('a;b\n1;"2;3"', { delimiter: ';' }).map(r => r.fields)).toEqual([['a', 'b'], ['1', '2;3']]);
        for (const delimiter of ['', '||', '"', '\n', '\r']) {
            expect(() => new CsvParser({ delimiter })).toThrow('delimiter');
        }
    });

    it('says the line of a quote that never closes and of a record that is too long', () => {
        expect(() => all('a,b\n1,"never closed')).toThrow(CsvFormatError);
        expect(() => all('a,b\n1,"never closed')).toThrow('line 2');
        expect(() => all('x'.repeat(30), { maxRecordChars: 10 })).toThrow('A record is too long (line 1)');
    });

    it('reads a stream of bytes with the bytes read so far, also with a multi-byte letter cut between two pieces', async () => {
        const bytes = Buffer.from('id,name\n1,Ñandú\n2,José');
        const cut = bytes.indexOf(0xc3) + 1;
        const pieces: Array<Buffer | string> = [bytes.subarray(0, cut), bytes.subarray(cut, cut + 4), bytes.subarray(cut + 4).toString()];
        const result: Array<{ fields: string[]; bytesRead: number }> = [];
        for await (const { record, bytesRead } of readCsvRecords(Readable.from(pieces))) result.push({ fields: record.fields, bytesRead });
        expect(result.map(item => item.fields)).toEqual([['id', 'name'], ['1', 'Ñandú'], ['2', 'José']]);
        expect(result[result.length - 1].bytesRead).toBe(bytes.length);
        expect(result[0].bytesRead).toBeLessThanOrEqual(bytes.length);
    });

    /** The records of [bytes] fed in pieces of [size] bytes, and what separated the columns */
    async function readIn(bytes: Buffer, size: number, options?: { delimiter?: string }) {
        const pieces: Buffer[] = [];
        for (let at = 0; at < bytes.length; at += size) pieces.push(bytes.subarray(at, at + size));
        const fields: string[][] = [];
        let used = '';
        for await (const { record, delimiter } of readCsvRecords(Readable.from(pieces), options)) {
            fields.push(record.fields);
            used = delimiter;
        }
        return { fields, used };
    }

    it('reads the CSV of Excel in Spanish: semicolons and the letters of Windows, however the file is cut', async () => {
        const rows = [['nombre', 'correo', 'nota'], ['Ñandú, S.A.', 'jose@example.com', 'canción'], ['Tomás', 't@example.com', 'a;b']];
        const text = 'nombre;correo;nota\r\nÑandú, S.A.;jose@example.com;canción\r\nTomás;t@example.com;"a;b"\r\n';
        for (const size of [1, 2, 7, 1000]) {
            expect(await readIn(Buffer.from(text, 'latin1'), size)).toEqual({ fields: rows, used: ';' });
            expect(await readIn(Buffer.from(text, 'utf8'), size)).toEqual({ fields: rows, used: ';' });
            expect(await readIn(Buffer.from('\uFEFF' + text, 'utf8'), size)).toEqual({ fields: rows, used: ';' });
            // "Unicode text" of Excel: tabs, two bytes for each letter
            expect(await readIn(Buffer.from('\uFEFF' + text.replace(/;/g, '\t').replace('"a\tb"', '"a;b"'), 'utf16le'), size)).toEqual({ fields: rows, used: '\t' });
        }
    });

    it('finds what separates the columns in the first line with something, and obeys the importer that says it', async () => {
        expect(await readIn(Buffer.from('\n\n"a;b;c",d\n1,2'), 3)).toEqual({ fields: [['a;b;c', 'd'], ['1', '2']], used: ',' });
        expect((await readIn(Buffer.from('solo\nuno'), 100)).used).toBe(',');
        expect((await readIn(Buffer.from('a|b|c'), 2)).fields).toEqual([['a', 'b', 'c']]);
        expect(await readIn(Buffer.from('a;b\n1;2'), 100, { delimiter: ',' })).toEqual({ fields: [['a;b'], ['1;2']], used: ',' });
        expect((await readIn(Buffer.from(''), 10)).fields).toEqual([]);
        // The euro and the long dash of Windows, not the control characters of Latin-1
        expect((await readIn(Buffer.from([0x61, 0x3b, 0x80, 0x0a]), 10)).fields).toEqual([['a', '€']]);
        // One bad byte in a file that is UTF-8 does not change the letters of the rest
        const torn = Buffer.concat([Buffer.from('año,x\n'), Buffer.from([0xff]), Buffer.from('ñ,y\n')]);
        expect((await readIn(torn, 7)).fields[1][0]).toContain('ñ');
    });
});

describe('CSV importers', () => {
    afterEach(() => clearCsvImporters());

    const columns = [
        { field: 'name', header: 'Name', required: true },
        { field: 'email', header: 'email', aliases: ['E-Mail'], required: true },
        { field: 'age', header: 'age', parse: (text: string) => { const n = Number(text); if (!Number.isInteger(n)) throw new Error('is not a whole number'); return n; } },
    ];

    it('registers an importer and lists the names', () => {
        registerCsvImporter({ name: 'customers', columns, saveBatch: async () => undefined });
        registerCsvImporter({ name: 'accounts', columns, entity: Upload });
        expect(csvImporterNames()).toEqual(['accounts', 'customers']);
        expect(getCsvImporter('customers')!.name).toBe('customers');
        expect(getCsvImporter('missing')).toBeNull();
    });

    it('refuses a badly defined importer', () => {
        const ok = { name: 'x', columns, saveBatch: async () => undefined };
        expect(() => registerCsvImporter({ ...ok, name: 'Bad Name' })).toThrow('importer name');
        expect(() => registerCsvImporter({ ...ok, columns: [] })).toThrow('at least one column');
        expect(() => registerCsvImporter({ ...ok, columns: [{ field: '', header: 'x' }] })).toThrow('field and a header');
        expect(() => registerCsvImporter({ ...ok, columns: [{ field: 'a', header: 'A' }, { field: 'b', header: 'x', aliases: [' a '] }] })).toThrow('used by two columns');
        expect(() => registerCsvImporter({ name: 'x', columns })).toThrow('needs an entity or a saveBatch');
    });

    it('finds the columns by header or alias in any order and letter case, and names the required ones that are missing', () => {
        registerCsvImporter({ name: 'customers', columns, saveBatch: async () => undefined });
        const importer = getCsvImporter('customers')!;
        const found = mapHeader(importer, ['  E-MAIL ', 'extra', 'name', 'AGE']);
        expect(found.missing).toEqual([]);
        expect(found.positions.map(item => [item.column.field, item.index])).toEqual([['name', 2], ['email', 0], ['age', 3]]);
        expect(mapHeader(importer, ['age']).missing).toEqual(['Name', 'email']);
        // A column that is not required may be absent
        expect(mapHeader(importer, ['name', 'email']).positions).toHaveLength(2);
    });

    it('builds a row, reporting every problem of it', async () => {
        const validate = jest.fn(async (row: any) => (row.email.includes('@') ? undefined : ['email is not valid']));
        registerCsvImporter({ name: 'customers', columns, saveBatch: async () => undefined, validate });
        const importer = getCsvImporter('customers')!;
        const { positions } = mapHeader(importer, ['name', 'email', 'age']);

        expect(await buildRow(importer, positions, [' Ana ', 'ana@example.com', '31'])).toEqual({ row: { name: 'Ana', email: 'ana@example.com', age: 31 }, errors: [] });
        // An optional empty value is left out; a missing field (a short record) too
        expect(await buildRow(importer, positions, ['Ana', 'ana@example.com', ''])).toEqual({ row: { name: 'Ana', email: 'ana@example.com' }, errors: [] });
        expect((await buildRow(importer, positions, ['Ana', 'ana@example.com'])).row).toEqual({ name: 'Ana', email: 'ana@example.com' });
        expect(await buildRow(importer, positions, ['', '', 'x'])).toEqual({ row: null, errors: ['Name is required', 'email is required', 'age: is not a whole number'] });
        // The check of the application runs only when the row is fine so far
        validate.mockClear();
        expect(await buildRow(importer, positions, ['Ana', 'nope', '1'])).toEqual({ row: null, errors: ['email is not valid'] });
        await buildRow(importer, positions, ['', 'x@y.z', '1']);
        expect(validate).toHaveBeenCalledTimes(1);
    });

    it('turns a parse error without a message into a generic one', async () => {
        registerCsvImporter({ name: 'customers', saveBatch: async () => undefined, columns: [{ field: 'n', header: 'n', parse: () => { throw {}; } }] });
        const importer = getCsvImporter('customers')!;
        expect(await buildRow(importer, mapHeader(importer, ['n']).positions, ['1'])).toEqual({ row: null, errors: ['n: is not valid'] });
    });
});

describe('upload targets', () => {
    afterEach(() => clearUploadTargets());

    it('registers, finds and replaces a target', async () => {
        expect(hasUploadTarget(DEFAULT_UPLOAD_TARGET)).toBe(false);
        registerUploadTarget('avatar', async () => 1);
        registerUploadTarget('avatar', async () => 2);
        expect(await uploadTarget('avatar')!({} as Upload, {})).toBe(2);
        expect(uploadTarget('other')).toBeNull();
        expect(hasUploadTarget('avatar')).toBe(true);
    });

    it('refuses a bad name', () => {
        expect(() => registerUploadTarget('Bad Name', async () => 1)).toThrow('target name');
    });
});

describe('checksums', () => {
    it('reads sha256:<hex> or a bare hex of 64 characters, in any letter case', () => {
        const hex = 'a'.repeat(64);
        expect(normalizeChecksum(`sha256:${hex.toUpperCase()}`)).toBe(`sha256:${hex}`);
        expect(normalizeChecksum(` ${hex} `)).toBe(`sha256:${hex}`);
        expect(normalizeChecksum(`sha256 ${hex}`)).toBe(`sha256:${hex}`);
        for (const bad of ['', null, undefined, 'sha1:' + 'a'.repeat(40), 'z'.repeat(64), 'a'.repeat(63)]) {
            expect(normalizeChecksum(bad as any)).toBeNull();
        }
    });

    it('computes the SHA-256 of a stored file, and says when it is not there', async () => {
        const storage = new LocalDiskStorage(path.join(TMP, 'checksum'));
        await storage.save('uploads/file.bin', Buffer.from('tenshi'));
        setFileStorage(storage);
        try {
            expect(await computeChecksum('uploads/file.bin')).toBe(`sha256:${crypto.createHash('sha256').update('tenshi').digest('hex')}`);
            await expect(computeChecksum('uploads/none.bin')).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
            await expect(computeChecksum('uploads/none.bin')).rejects.toBeInstanceOf(UploadError);
        } finally {
            setFileStorage(null);
        }
    });

    it('takes the id of tus without its folder', () => {
        expect(uploadIdOf('uploads/abc123')).toBe('abc123');
        expect(uploadIdOf('abc123')).toBe('abc123');
    });
});

describe('storage: stat and ranges', () => {
    it('the local storage reads some bytes and says the size without reading', async () => {
        const storage = new LocalDiskStorage(path.join(TMP, 'local-range'));
        await storage.save('a/b.bin', Buffer.from('0123456789'), { contentType: 'application/octet-stream' });
        expect(await storage.stat('a/b.bin')).toEqual({ size: 10, contentType: 'application/octet-stream' });
        expect(await storage.stat('a/none.bin')).toBeNull();
        // A folder is not a file
        expect(await storage.stat('a')).toBeNull();
        const part = await storage.read('a/b.bin', { start: 3, end: 6 });
        expect(part!.size).toBe(4);
        const chunks: Buffer[] = [];
        for await (const chunk of part!.stream) chunks.push(chunk as Buffer);
        expect(Buffer.concat(chunks).toString()).toBe('3456');
        expect(await storage.read('a/none.bin', { start: 0, end: 1 })).toBeNull();
    });

    it('S3 asks for a range and for the size with a HEAD', async () => {
        const sent: any[] = [];
        const missing = (name: string, status: number) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
        const client = {
            send: async (command: any) => {
                sent.push(command);
                const key = command.input.Key;
                if (key === 'gone.bin') throw missing('NotFound', 404);
                if (key === 'broken.bin') throw Object.assign(new Error('boom'), { name: 'InternalError' });
                if (command.constructor.name === 'HeadObjectCommand') return { ContentLength: 12, ContentType: key === 'untyped.pdf' ? undefined : 'text/plain' };
                return { Body: Readable.from([Buffer.from('abc')]), ContentLength: 3, ContentType: 'text/plain' };
            },
        };
        const storage = new S3Storage({ BUCKET_NAME: 'bucket', REGION: 'us-east-1' }, client, async () => 'https://signed.example/x');
        expect(await storage.stat('a.txt')).toEqual({ size: 12, contentType: 'text/plain' });
        expect(await storage.stat('untyped.pdf')).toEqual({ size: 12, contentType: 'application/pdf' });
        expect(await storage.stat('gone.bin')).toBeNull();
        await expect(storage.stat('broken.bin')).rejects.toThrow('boom');

        const file = await storage.read('a.txt', { start: 5, end: 7 });
        expect(file!.size).toBe(3);
        expect(sent[sent.length - 1].input.Range).toBe('bytes=5-7');
        await storage.read('a.txt');
        expect(sent[sent.length - 1].input.Range).toBeUndefined();
    });
});

describe('answers of the module', () => {
    const upload = Object.assign(new Upload(), {
        id: 3, upload_id: 'ab'.repeat(16), storage_key: `uploads/${'ab'.repeat(16)}`, file_name: 'big.zip', content_type: 'application/zip', size: 1000,
        bytes_received: 250, status: 'active', checksum: null, target: 'document', target_id: null, error_message: null,
        expires_at: new Date('2026-11-29T00:00:00Z'), completed_at: null, created_date: new Date('2026-11-28T00:00:00Z'),
    });

    it('shows the progress of an upload and where to continue it, never the key of the storage', () => {
        const answer = uploadToResponse(upload);
        expect(answer).toMatchObject({ id: 3, name: 'big.zip', size: 1000, bytes_received: 250, percent: 25, status: 'active', upload_url: `/uploads/files/${'ab'.repeat(16)}`, completed_at: null });
        expect(JSON.stringify(answer)).not.toContain('storage_key');
        expect(answer.expires_at).toBe('2026-11-29T00:00:00.000Z');
        expect(uploadToResponse({ ...upload, status: 'complete', bytes_received: 1000, completed_at: new Date('2026-11-28T01:00:00Z') } as Upload)).toMatchObject({ percent: 100, completed_at: '2026-11-28T01:00:00.000Z' });
    });

    it('computes a percentage', () => {
        expect(percentOf(1, 3)).toBe(33.33);
        expect(percentOf(5, 0)).toBe(100);
        expect(percentOf(9, 3)).toBe(100);
    });

    it('shows an import with its report, and survives a damaged report', () => {
        const row = Object.assign(new DataImport(), {
            id: 1, importer: 'customers', status: 'running', read_bytes: 50, total_bytes: 200, processed_rows: 5, imported_rows: 4, failed_rows: 1,
            errors: JSON.stringify([{ line: 3, errors: ['x'] }]), error_message: null, started_at: new Date('2026-11-28T00:00:00Z'), finished_at: null, created_date: new Date('2026-11-28T00:00:00Z'),
        });
        expect(importToResponse(row)).toMatchObject({ percent: 25, errors: [{ line: 3, errors: ['x'] }], failed_rows: 1, finished_at: null });
        expect(importToResponse({ ...row, errors: '{broken' } as DataImport).errors).toEqual([]);
        expect(importToResponse({ ...row, errors: null } as DataImport).errors).toEqual([]);
        expect(importToResponse({ ...row, status: 'completed' } as DataImport).percent).toBe(100);
    });

    it('shows an extraction without its text unless asked', () => {
        const row = Object.assign(new TextExtraction(), { id: 2, source_name: 'a.pdf', kind: 'pdf', status: 'completed', page_count: 2, char_count: 5, truncated: 0, text: 'hello', error_message: null, created_date: new Date('2026-11-28T00:00:00Z') });
        expect(extractionToResponse(row, false)).not.toHaveProperty('text');
        expect(extractionToResponse(row, true)).toMatchObject({ text: 'hello', pages: 2, characters: 5, truncated: false });
    });

    it('chooses the type of the document of an upload', () => {
        expect(documentTypeOf('image/png', 'a.bin')).toBe('IMG');
        expect(documentTypeOf(null, 'photo.JPG')).toBe('IMG');
        expect(documentTypeOf('application/pdf', 'a')).toBe('DOC');
        expect(documentTypeOf('text/csv', 'a')).toBe('DOC');
        expect(documentTypeOf('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'a')).toBe('DOC');
        expect(documentTypeOf('application/vnd.ms-excel', 'a')).toBe('DOC');
        expect(documentTypeOf(null, 'report.xlsx')).toBe('DOC');
        expect(documentTypeOf('application/zip', 'a.zip')).toBe('OTHER');
    });
});

describe('the tus packages are optional', () => {
    it('says what to install when the package of tus is missing', async () => {
        const name = '@tus/server';
        await jest.isolateModulesAsync(async () => {
            jest.doMock(name, () => { throw new Error('Cannot find module'); });
            const { getTusServer } = require('@TenshiJS/uploads/TusServer');
            const { UploadError: FreshError } = require('@TenshiJS/uploads/UploadService');
            let failure: any;
            try {
                getTusServer();
            } catch (error) {
                failure = error;
            }
            expect(failure).toBeInstanceOf(FreshError);
            expect(failure).toMatchObject({ code: 'INVALID_REQUEST', statusCode: 503 });
            expect(failure.message).toContain(`npm install ${name}`);
        });
        jest.dontMock(name);
    });
});
describe('the limit of a plan for the largest file', () => {
    it('can be written in the plan with its name uploads.max_file_mb (a metric may have a dot)', () => {
        expect(parsePlanBody({ limits: { 'uploads.max_file_mb': 200 } }, false).limits).toEqual({ 'uploads.max_file_mb': 200 });
    });
});