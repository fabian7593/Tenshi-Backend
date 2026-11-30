import LogRepository from '@TenshiJS/builtin/log/repositories/LogRepository';
import UserRepository from '@TenshiJS/builtin/user/repositories/UserRepository';
import { DBPersistanceFactory } from '@TenshiJS/persistance/DBPersistanceFactory';

/*
    The SQL that used to live in two controllers now lives in their repositories: the stored procedure
    that lists the logs, and the "close the old sessions of a user" update of a role change. Both are
    checked here without a database, with a fake adapter and a fake entity manager.
*/

describe('LogRepository.findByFilters', () => {
    afterEach(() => jest.restoreAllMocks());

    it('calls the stored procedure with the filters, the page size and the page, and releases the connection', async () => {
        const calls: any[][] = [];
        const released: any[] = [];
        const adapter: any = {
            getConnection: async () => 'connection',
            releaseConnection: (conn: any) => released.push(conn),
            executeQuery: async (...args: any[]) => { calls.push(args); return [{ id: 1 }]; },
        };
        jest.spyOn(DBPersistanceFactory, 'createDBAdapterPersistance').mockReturnValue(adapter);

        // Without the constructor: it opens the database connection, which a unit test never needs
        const repository: LogRepository = Object.create(LogRepository.prototype);
        const rows = await repository.findByFilters('production', 'u1', 'error', 2, 20);

        expect(rows).toEqual([{ id: 1 }]);
        expect(calls).toEqual([['connection', 'CALL GetLogsWithFilters(?, ?, ?, ?, ?)', ['production', 'u1', 'error', 20, 2]]]);
        expect(released).toEqual(['connection']);
    });
});

describe('UserRepository.markSessionsValidAfter', () => {
    it('raises sessions_valid_after of the user, never lowering it', async () => {
        const queries: any[][] = [];
        const repository: any = Object.create(UserRepository.prototype);
        repository.ready = async () => undefined;
        repository.activeManager = () => ({ query: async (...args: any[]) => { queries.push(args); } });

        await repository.markSessionsValidAfter(7, 1234);

        expect(queries).toHaveLength(1);
        expect(queries[0][0]).toMatch(/UPDATE users SET sessions_valid_after = GREATEST\(COALESCE\(sessions_valid_after, 0\), \?\) WHERE id = \?/);
        expect(queries[0][1]).toEqual([1234, 7]);
    });
});