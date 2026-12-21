import { Readable } from 'stream';
import { Job } from '@TenshiJS/entity/Job';
import { DataImport } from '@TenshiJS/entity/DataImport';
import { clearCsvImporters, CsvImporter, describeImporter, importerText, registerCsvImporter } from '@TenshiJS/imports/CsvImporters';
import { columnChoiceOf, ImportError, mapHeader, readColumnChoice } from '@TenshiJS/imports/ImportService';
import { previewRecords } from '@TenshiJS/imports/ImportPreview';
import { notSavedText } from '@TenshiJS/imports/ImportTexts';
import { csvCell, errorsCsv, errorsFileName, problemsOf } from '@TenshiJS/imports/ImportErrorsFile';
import { importOutcome } from '@TenshiJS/imports/ImportTask';
import { clearTaskKinds, describeTask, registerTaskKind, settledOutcomeOf, STATUSES_OF, taskStateOf } from '@TenshiJS/queue/TaskKinds';
import { jobToResponse } from '@TenshiJS/builtin/jobs/dtos/JobDTO';

/*
    Phase 4 (spec 130, d6 and d7): the pieces of the imports in four steps and of My tasks that need no database: the
    columns a person matches, the preview, the file of the rows with errors, and the tasks in words.
*/

const IMPORTER: CsvImporter = {
    name: 'people',
    label: { en: 'People', es: 'Personas' },
    columns: [
        { field: 'name', header: 'name', required: true, label: { en: 'Name', es: 'Nombre' } },
        { field: 'email', header: 'email', aliases: ['e-mail'], required: true, label: 'Email', hint: { en: 'Where they get the invitation' } },
        { field: 'age', header: 'age', parse: (text: string) => { if (!/^\d+$/.test(text)) throw new Error('is not a whole number'); return Number(text); } },
    ],
    validate: (row: any) => (String(row.email).includes('@') ? [] : ['email is not valid']),
    saveBatch: async () => undefined,
};

const streamOf = (text: string) => Readable.from([Buffer.from(text)]);

function jobOf(fields: Partial<Job>): Job {
    return Object.assign(new Job(), {
        id: 7, queue: 'files', type: 'tenshi:csv-import', payload: JSON.stringify({ importId: 3 }), status: 'succeeded', attempts: 1, max_attempts: 5,
        run_at: new Date(), locked_by: null, locked_until: null, last_error: null, idempotency_key: null, user_id: 'u1', organization_id: 'o1', outcome: null,
        title: 'people.csv', created_date: new Date('2026-12-20T10:00:00Z'), updated_date: new Date(), finished_at: new Date('2026-12-20T10:00:05Z'),
    }, fields);
}

afterEach(() => {
    clearTaskKinds();
    clearCsvImporters();
});

describe('the columns a person matches', () => {
    it('a chosen column wins over the header; "" leaves a field out; the others are found by their names', () => {
        const mapped = mapHeader(IMPORTER, ['Full name', 'E-mail', 'Age'], { name: 'Full name', age: '' });
        expect(mapped.positions.map(position => [position.column.field, position.index])).toEqual([['name', 0], ['email', 1]]);
        expect(mapped.missing).toEqual([]);
        // A chosen header that is not in the file is missing when the field is required
        expect(mapHeader(IMPORTER, ['name', 'email'], { email: 'Mail' }).missing).toEqual(['email']);
        // Without a choice, as before
        expect(mapHeader(IMPORTER, ['NAME', 'e-mail']).missing).toEqual([]);
    });

    it('accepts only fields of the importer and texts', () => {
        expect(readColumnChoice(IMPORTER, undefined)).toBeNull();
        expect(readColumnChoice(IMPORTER, { email: 'Mail' })).toEqual({ email: 'Mail' });
        expect(() => readColumnChoice(IMPORTER, { phone: 'x' })).toThrow(ImportError);
        expect(() => readColumnChoice(IMPORTER, { email: 5 })).toThrow(ImportError);
        expect(() => readColumnChoice(IMPORTER, ['email'])).toThrow(ImportError);
        expect(() => readColumnChoice(IMPORTER, { email: 'x'.repeat(201) })).toThrow(ImportError);
        expect(columnChoiceOf('{"email":"Mail"}')).toEqual({ email: 'Mail' });
        expect(columnChoiceOf('[1]')).toBeNull();
        expect(columnChoiceOf('{broken')).toBeNull();
        expect(columnChoiceOf(null)).toBeNull();
    });

    it('describes an importer in the language of the person (English when it has no text for it)', () => {
        registerCsvImporter(IMPORTER);
        expect(describeImporter(IMPORTER, 'es')).toEqual({
            name: 'people', label: 'Personas', delimiter: null,
            columns: [
                { field: 'name', header: 'name', aliases: [], label: 'Nombre', hint: null, required: true },
                { field: 'email', header: 'email', aliases: ['e-mail'], label: 'Email', hint: 'Where they get the invitation', required: true },
                { field: 'age', header: 'age', aliases: [], label: 'age', hint: null, required: false },
            ],
        });
        expect(importerText({ es: 'Hola' }, 'pt-BR', 'x')).toBe('Hola');
        expect(importerText({ 'pt-BR': 'Olá', en: 'Hi' }, 'pt-BR', 'x')).toBe('Olá');
        expect(importerText({ es: 'Hola', en: 'Hi' }, 'es-CR', 'x')).toBe('Hola');
        expect(importerText(undefined, 'es', 'fallback')).toBe('fallback');
    });
});

describe('the preview of an import', () => {
    const csv = 'Full name,E-mail,Age\nAna,a@example.com,30\n,b@example.com,2\nCarl,nope,x\nDee,d@example.com,\n';

    it('says which column fills each field, the good rows and the wrong ones with their line', async () => {
        const preview = await previewRecords(IMPORTER, streamOf(csv), { name: 'Full name' }, 'en', 100);
        expect(preview).toMatchObject({
            importer: 'people', headers: ['Full name', 'E-mail', 'Age'], missing: [], rows_checked: 4, complete: true, good_rows: 2, failed_rows: 2,
            problems: [{ line: 3, errors: ['Name is required'] }, { line: 4, errors: ['age: is not a whole number'] }],
        });
        expect(preview.columns).toEqual([
            { field: 'name', label: 'Name', required: true, header: 'Full name' },
            { field: 'email', label: 'Email', required: true, header: 'E-mail' },
            { field: 'age', label: 'age', required: false, header: 'Age' },
        ]);
        expect(preview.sample).toEqual([
            { line: 2, values: { name: 'Ana', email: 'a@example.com', age: '30' } },
            { line: 5, values: { name: 'Dee', email: 'd@example.com', age: '' } },
        ]);
    });

    it('stops at the rows it may read, and checks no row while a required field has no column', async () => {
        const limited = await previewRecords(IMPORTER, streamOf(csv), { name: 'Full name' }, 'en', 2);
        expect(limited).toMatchObject({ rows_checked: 2, complete: false, good_rows: 1, failed_rows: 1 });
        const missing = await previewRecords(IMPORTER, streamOf(csv), null, 'en', 100);
        expect(missing).toMatchObject({ missing: ['name'], rows_checked: 0, complete: false });
        expect(missing.columns.find(column => column.field === 'name')?.header).toBeNull();
    });

    it('takes the names of the screen as headers, and says what is wrong in the language of the person', async () => {
        const spanish = await previewRecords(IMPORTER, streamOf('Nombre;Email\nAna;a@example.com\n;b@example.com\n'), null, 'es', 100);
        expect(spanish).toMatchObject({ headers: ['Nombre', 'Email'], missing: [], good_rows: 1, failed_rows: 1, problems: [{ line: 3, errors: ['Falta Nombre'] }] });
        // The name of a field wins over what another one is called on the screen
        const crossed = { ...IMPORTER, columns: [{ field: 'code', header: 'code', label: 'name' }, { field: 'name', header: 'name', required: true }] };
        expect(mapHeader(crossed, ['name']).positions.map(item => item.column.field)).toEqual(['name']);
    });

    it('never shows the message of the database for a row that was not saved', () => {
        expect(notSavedText({ code: 'ER_DUP_ENTRY', message: "Duplicate entry 'a' for key 'UQ_x'" }, 'es')).toBe('no se pudo guardar: ya existe uno igual');
        expect(notSavedText(new Error("Column 'x' cannot be null"), 'en')).toBe('could not be saved');
        expect(notSavedText(null, 'fr')).toBe('could not be saved');
    });

    it('refuses an empty file and a broken one in words', async () => {
        await expect(previewRecords(IMPORTER, streamOf(''), null, 'en', 10)).rejects.toMatchObject({ code: 'INVALID_FILE' });
        await expect(previewRecords(IMPORTER, streamOf('name,email\n"never closed,a@x\n'), null, 'en', 10)).rejects.toMatchObject({ code: 'INVALID_FILE' });
    });
});

describe('the file of the rows with errors', () => {
    it('keeps the row as it was, adds what is wrong, and never lets a cell run as a formula', () => {
        const text = errorsCsv(['name', 'email'], [{ line: 3, fields: ['=HYPERLINK("x")', 'a,b'] }], [{ line: 3, errors: ['email is not valid', 'x'] }]);
        expect(text.startsWith('\uFEFF')).toBe(true);
        expect(text.slice(1).split('\r\n')).toEqual(['name,email,Problem', `"'=HYPERLINK(""x"")","a,b",email is not valid; x`, '']);
        // Without the file: the line and the problem
        expect(errorsCsv(null, [], [{ line: 9, errors: ['bad'] }]).slice(1)).toBe('Line,Problem\r\n9,bad\r\n');
        expect(errorsCsv(null, [], [{ line: 9, errors: ['mal'] }], ';', 'es').slice(1)).toBe('Fila;Problema\r\n9;mal\r\n');
        // A delimiter of the importer
        expect(errorsCsv(['a'], [{ line: 2, fields: ['x;y'] }], [{ line: 2, errors: ['e'] }], ';').slice(1)).toBe('a;Problem\r\n"x;y";e\r\n');
    });

    it('protects only what a spreadsheet would run', () => {
        expect(csvCell('+1 555')).toBe("'+1 555");
        expect(csvCell('@sum')).toBe("'@sum");
        expect(csvCell('-5')).toBe('-5');
        expect(csvCell('-2.5')).toBe('-2.5');
        expect(csvCell('-x+1')).toBe("'-x+1");
        expect(csvCell('say "hi"')).toBe('"say ""hi"""');
        expect(csvCell('two\nlines')).toBe('"two\nlines"');
    });

    it('names the file after the import and reads the problems it kept', () => {
        expect(errorsFileName('customers.csv')).toBe('customers-errors.csv');
        expect(errorsFileName('a/b"c.CSV')).toBe('a_b_c-errors.csv');
        expect(errorsFileName(null)).toBe('import-errors.csv');
        expect(problemsOf({ errors: '[{"line":2,"errors":["x"]},{"line":"no"}]' })).toEqual([{ line: 2, errors: ['x'] }]);
        expect(problemsOf({ errors: '{broken' })).toEqual([]);
    });
});

describe('the tasks in words', () => {
    it('turns the statuses of the queue into five states', () => {
        expect(taskStateOf('pending')).toBe('waiting');
        expect(taskStateOf('failed')).toBe('waiting');
        expect(taskStateOf('running')).toBe('working');
        expect(taskStateOf('succeeded')).toBe('done');
        expect(taskStateOf('dead')).toBe('failed');
        expect(taskStateOf('canceled')).toBe('canceled');
        expect(STATUSES_OF.waiting).toEqual(['pending', 'failed']);
    });

    it('a job of an unknown type is a "task" with the state of the queue, and never shows its error', async () => {
        const view = await describeTask(jobOf({ type: 'something:else', status: 'dead', last_error: 'TypeError: x is undefined' }));
        expect(view).toEqual({
            id: 7, kind: 'task', title: 'people.csv', state: 'failed', retrying: false, reason: null, result: null, link: null,
            created_date: '2026-12-20T10:00:00.000Z', finished_at: '2026-12-20T10:00:05.000Z',
        });
        expect((await describeTask(jobOf({ type: 'x', status: 'failed' }))).retrying).toBe(true);
    });

    it('the work speaks once the queue ran it: an import that failed as a whole is failed, with its reason', async () => {
        registerTaskKind('tenshi:csv-import', { kind: 'import', outcome: async () => ({ state: 'failed', reason: 'The file has no column email', result: { added: 0 } }) });
        const done = await describeTask(jobOf({}));
        expect(done).toMatchObject({ kind: 'import', state: 'failed', reason: 'The file has no column email', result: { added: 0 } });
        // Still waiting in the queue: waiting, whatever the work says
        expect(await describeTask(jobOf({ status: 'pending' }))).toMatchObject({ state: 'waiting', reason: null });
        // An outcome that throws leaves the state of the queue
        registerTaskKind('tenshi:csv-import', { kind: 'import', outcome: async () => { throw new Error('db down'); } });
        expect(await describeTask(jobOf({}))).toMatchObject({ kind: 'import', state: 'done', result: null });
        expect(() => registerTaskKind('x', { kind: 'Not Valid' })).toThrow();
    });

    it('keeps the failed outcome the worker saw, so the filter "failed" finds it', async () => {
        registerTaskKind('tenshi:csv-import', { kind: 'import', outcome: async () => ({ state: 'failed', reason: 'No column email' }) });
        expect(await settledOutcomeOf(jobOf({}))).toBe('failed');
        registerTaskKind('tenshi:csv-import', { kind: 'import', outcome: async () => ({ state: 'done' }) });
        expect(await settledOutcomeOf(jobOf({}))).toBeNull();
        clearTaskKinds();
        expect(await settledOutcomeOf(jobOf({}))).toBeNull();
        // Without its kind (another process), the kept outcome still says failed
        expect(await describeTask(jobOf({ outcome: 'failed' }))).toMatchObject({ state: 'failed' });
    });

    it('reads the import of a job only when it is of the same person and company', async () => {
        const row = Object.assign(new DataImport(), {
            id: 3, user_id: 'u1', tenant_id: 'o1', status: 'completed', processed_rows: 10, imported_rows: 9, failed_rows: 1, error_message: null,
        });
        const repository = { findForJob: async () => row } as any;
        expect(await importOutcome(jobOf({}), { importId: 3 }, repository)).toEqual({
            state: 'done', reason: null, result: { rows: 10, added: 9, failed: 1 }, link: { kind: 'import', id: 3 },
        });
        expect(await importOutcome(jobOf({ user_id: 'u2' }), { importId: 3 }, repository)).toBeNull();
        expect(await importOutcome(jobOf({ organization_id: 'o2' }), { importId: 3 }, repository)).toBeNull();
        expect(await importOutcome(jobOf({}), { importId: 'x' }, repository)).toBeNull();
        const failed = { findForJob: async () => ({ ...row, status: 'failed', error_message: 'The file is empty' }) } as any;
        expect(await importOutcome(jobOf({}), { importId: 3 }, failed)).toMatchObject({ state: 'failed', reason: 'The file is empty' });
    });

    it('the admin answer says who started a job and where, with its state in words', async () => {
        const job = jobOf({});
        const people = { users: new Map([['u1', 'An owner']]), organizations: new Map([['o1', 'A restaurant']]) };
        expect(jobToResponse(job, await describeTask(job), people)).toMatchObject({
            title: 'people.csv', user_id: 'u1', organization_id: 'o1', started_by: 'An owner', organization: 'A restaurant', kind: 'task', state: 'done',
        });
        expect(jobToResponse(jobOf({ user_id: null, organization_id: null }))).toMatchObject({ started_by: null, organization: null });
    });
});
