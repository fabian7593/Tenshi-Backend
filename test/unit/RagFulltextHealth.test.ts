import {
    ragFulltextHealthWith, rebuildRagFulltextWith, repairRagFulltextIfDamagedWith, wordToLookFor, SqlRunner
} from '@TenshiJS/ai/rag/RagFulltextIndex';
import { RAG_REBUILD_COMMAND, ragRepairAdvice, warnIfRagFulltextDamaged } from '@TenshiJS/ai/rag/RagMaintenance';
import { runDoctor } from '@TenshiJS/persistance/Doctor';

/*
    2.1m, point 3: the health of the FULLTEXT index of rag_chunks (doctor, the warning at start, the setup of the tests). The database
    is a function that answers by the kind of statement: no database in the unit tests.
*/

interface Fake { exists: boolean; chunks: string[]; found: number | Error | ((id: unknown) => number); statements: string[]; rebuilt: number }

function fakeDatabase(options: Partial<Fake> = {}): { run: SqlRunner; state: Fake } {
    const state: Fake = { exists: true, chunks: ['The zebrafruit grows only here.'], found: 1, statements: [], rebuilt: 0, ...options };
    const run: SqlRunner = async (sql, params) => {
        state.statements.push(sql);
        if (sql.includes('information_schema.tables')) return [{ total: state.exists ? 1 : 0 }];
        if (sql.startsWith('SELECT id, content')) return state.chunks.map((content, index) => ({ id: index + 1, content }));
        if (sql.includes('MATCH(content)')) {
            if (state.found instanceof Error) throw state.found;
            return [{ total: typeof state.found === 'function' ? state.found(params?.[0]) : state.found }];
        }
        if (sql.startsWith('OPTIMIZE TABLE')) { state.rebuilt++; return [{ Msg_type: 'status', Msg_text: 'OK' }]; }
        if (sql.startsWith('SELECT COUNT(*)')) return [{ total: 3 }];
        throw new Error(`unexpected statement: ${sql}`);
    };
    return { run, state };
}

describe('the health of the FULLTEXT index of the RAG', () => {
    it('picks a word the index must hold, never a short or an ignored one', () => {
        expect(wordToLookFor('A big zebrafruit here')).toBe('zebrafruit');
        expect(wordToLookFor('the and for about where')).toBeNull();
        expect(wordToLookFor('')).toBeNull();
        expect(wordToLookFor('12345 abcdef')).toBe('abcdef');
    });

    it('ok when the index finds the word of a chunk', async () => {
        const { run } = fakeDatabase();
        expect(await ragFulltextHealthWith(run)).toEqual(expect.objectContaining({ status: 'ok' }));
    });

    it('damaged when a word that is in a chunk is not found, or the index cannot be used', async () => {
        expect((await ragFulltextHealthWith(fakeDatabase({ found: 0 }).run)).status).toBe('damaged');
        const missing = Object.assign(new Error("Can't find FULLTEXT index matching the column list"), { code: 'ER_FT_MATCHING_KEY_NOT_FOUND' });
        const health = await ragFulltextHealthWith(fakeDatabase({ found: missing }).run);
        expect(health).toEqual({ status: 'damaged', detail: 'the FULLTEXT index cannot be used (ER_FT_MATCHING_KEY_NOT_FOUND)' });
    });

    it('damaged when only one of the newest chunks is not found, even if another one has the same word', async () => {
        const chunks = ['The zebrafruit grows here.', 'A zebrafruit for everybody.', 'x y z'];
        const { run, state } = fakeDatabase({ chunks, found: id => id === 2 ? 0 : 1 });
        expect((await ragFulltextHealthWith(run)).status).toBe('damaged');
        // Each chunk is looked for by its own id
        expect(state.statements.filter(sql => sql.includes('MATCH(content)')).every(sql => sql.includes('id = ?'))).toBe(true);
        expect((await ragFulltextHealthWith(fakeDatabase({ chunks }).run)).status).toBe('ok');
    });

    it('nothing to check without the table, without chunks or without a word', async () => {
        expect((await ragFulltextHealthWith(fakeDatabase({ exists: false }).run)).status).toBe('no-table');
        expect((await ragFulltextHealthWith(fakeDatabase({ chunks: [] }).run)).status).toBe('no-data');
        expect((await ragFulltextHealthWith(fakeDatabase({ chunks: ['a b c'] }).run)).status).toBe('no-data');
    });

    it('rebuilds only when it is damaged; and says there is nothing to rebuild when the table was never created', async () => {
        const healthy = fakeDatabase();
        expect(await repairRagFulltextIfDamagedWith(healthy.run)).toBe(false);
        expect(healthy.state.rebuilt).toBe(0);
        const damaged = fakeDatabase({ found: 0 });
        expect(await repairRagFulltextIfDamagedWith(damaged.run)).toBe(true);
        expect(damaged.state.rebuilt).toBe(1);
        await expect(rebuildRagFulltextWith(fakeDatabase({ exists: false }).run)).rejects.toThrow('module ai was never installed');
    });

    it('the advice names the exact command, and doctor reports a damaged index as a problem with it', async () => {
        const advice = ragRepairAdvice('a word is not found');
        expect(advice).toContain(RAG_REBUILD_COMMAND);
        expect(RAG_REBUILD_COMMAND).toBe('npm run rag:rebuild-fulltext');
        const dataSource = (run: SqlRunner) => ({ options: { type: 'mariadb' }, query: (sql: string, params?: unknown[]) => run(sql, params) }) as any;

        const findings = await runDoctor(dataSource(fakeDatabase({ found: 0 }).run));
        // The doctor has more checks (the fonts of the receipts): this is the one of the RAG
        expect(findings.filter(finding => finding.check === 'rag-fulltext'))
            .toEqual([expect.objectContaining({ level: 'problem', message: expect.stringContaining('npm run rag:rebuild-fulltext') })]);
        expect((await runDoctor(dataSource(fakeDatabase().run)))[0].level).toBe('ok');
        expect((await runDoctor(dataSource(fakeDatabase({ exists: false }).run)))[0].level).toBe('note');
        const broken = await runDoctor({ options: { type: 'mariadb' }, query: async () => { throw Object.assign(new Error('secret text'), { code: 'ECONNRESET' }); } } as any);
        expect(broken[0]).toEqual(expect.objectContaining({ level: 'problem', message: 'the check could not run: ECONNRESET' }));
    });

    it('the warning at start only warns (never throws), and only when the index is damaged', async () => {
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const dataSource = (run: SqlRunner) => ({ options: { type: 'mariadb' }, query: (sql: string, params?: unknown[]) => run(sql, params) }) as any;
            await warnIfRagFulltextDamaged(dataSource(fakeDatabase().run));
            expect(warn).not.toHaveBeenCalled();
            await warnIfRagFulltextDamaged(dataSource(fakeDatabase({ found: 0 }).run));
            expect(warn).toHaveBeenCalledTimes(1);
            expect(String(warn.mock.calls[0][0])).toContain('npm run rag:rebuild-fulltext');
            await warnIfRagFulltextDamaged({ options: { type: 'mariadb' }, query: async () => { throw new Error('down'); } } as any);
            await warnIfRagFulltextDamaged(null);
            expect(warn).toHaveBeenCalledTimes(1);
        } finally {
            warn.mockRestore();
        }
    });
});
