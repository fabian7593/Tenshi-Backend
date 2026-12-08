import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { loadModuleCatalog } from '../../automation/ModuleCatalog';

/*
    Loading the modules of the application never opens the database. The installer (`npm run tenshi init`) and
    `npm run tenshi module enable|disable` read the catalog of modules, which imports every module: an object built at
    import time that opens the connection would start the database there (migrations and seeds included) as a side effect,
    before the project is configured, and keep the process alive. A shared service is made on its first use instead.
*/

describe('loading the modules of the application', () => {
    it('never starts the database connection', async () => {
        const callers: string[] = [];
        const start = jest.spyOn(Database, 'getInstance').mockImplementation(() => {
            // The first frame of the application that built the object (not jest, not this file, not a repository)
            const frames = String(new Error().stack).split('\n').slice(1).map(line => line.trim());
            const builder = frames.find(line => /[\\/](tenshi|src)[\\/]/.test(line) && !/node_modules|Repositor(y|ies)\.ts/.test(line));
            callers.push(builder ?? frames.slice(0, 6).join(' | '));
            // Never resolves: nothing may wait for a connection here
            return new Promise(() => undefined);
        });
        try {
            const catalog = await loadModuleCatalog();
            expect(catalog.length).toBeGreaterThan(0);
            // One turn of the event loop: a start made in the background (a repository built at import) is seen too
            await new Promise(resolve => setImmediate(resolve));
            expect(callers).toEqual([]);
        } finally {
            start.mockRestore();
        }
    });
});
