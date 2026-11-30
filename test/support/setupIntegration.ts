import { prepareTestEnv } from './testEnv';

prepareTestEnv('integration');
// Logs are written to the database by the log tests only (they clean up their rows)
process.env.TENSHI__LOG__LOG_DATABASE = 'false';
// The modules of the application (src/appModules.ts): the connection loads their entities and
// migrations. Required after prepareTestEnv: the modules read the configuration when they load
require('@index/appModules');
