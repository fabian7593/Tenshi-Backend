/**
 * Three levels of tests (README, Tests):
 *  - unit:        no database, no network (test/unit)
 *  - integration: repositories and services against a MariaDB test database (test/integration)
 *  - e2e:         the whole Express app in-process with supertest (test/e2e)
 *
 * Integration and e2e read the database settings from the file in TENSHI_ENV_FILE (or .env.test),
 * or from TENSHI_TEST_DB_* environment variables (CI). See test/support/testEnv.ts.
 *
 * @type {import('jest').Config}
 */
const moduleNameMapper = {
  '^@TenshiJS/(.*)$': '<rootDir>/tenshi/$1',
  '^tenshi/(.*)$': '<rootDir>/tenshi/$1',
  '^@index/(.*)$': '<rootDir>/src/$1',
  '^@modules/(.*)$': '<rootDir>/src/modules/$1',
  '^@entity/(.*)$': '<rootDir>/src/entity/$1',
  '^@data/(.*)$': '<rootDir>/src/data/json/$1'
};

const base = {
  testEnvironment: 'node',
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {}],
    // The ESM-only packages listed in transformIgnorePatterns are turned into CommonJS
    '^.+\\.m?js$': '<rootDir>/test/support/esmToCjsTransformer.js',
  },
  transformIgnorePatterns: ['/node_modules/(?!(@tus|srvx|unpdf|@seriousme)/)'],
  moduleNameMapper,
  rootDir: __dirname,
  // Inside the project (not the system temp folder)
  cacheDirectory: '<rootDir>/node_modules/.cache/jest',
};

module.exports = {
  // Database suites can take a while (schema synchronization, bcrypt)
  testTimeout: 120000,
  collectCoverageFrom: [
    'tenshi/**/*.ts',
    'src/**/*.ts',
    '!src/server.ts',
    '!tenshi/aliases.ts',
    '!tenshi/seeds/**',
    // Entry files of the CLI (their logic lives in tenshi/persistance/Setup.ts, which is tested)
    '!tenshi/cli/**',
  ],
  coverageReporters: ['text-summary', 'lcov'],
  projects: [
    {
      ...base,
      displayName: 'unit',
      testMatch: ['<rootDir>/test/unit/**/*.test.ts'],
      setupFiles: ['<rootDir>/test/support/setupUnit.ts'],
      // Waits for a database start a test left running (it fails at once in the unit tests), see the file
      setupFilesAfterEnv: ['<rootDir>/test/support/afterEachUnitFile.ts'],
    },
    {
      ...base,
      displayName: 'integration',
      testMatch: ['<rootDir>/test/integration/**/*.test.ts'],
      setupFiles: ['<rootDir>/test/support/setupIntegration.ts'],
      // Repairs the FULLTEXT index of rag_chunks of the TEST database when an abrupt shutdown damaged it (only that one)
      globalSetup: '<rootDir>/test/support/globalSetupDb.ts',
    },
    {
      ...base,
      displayName: 'e2e',
      testMatch: ['<rootDir>/test/e2e/**/*.test.ts'],
      setupFiles: ['<rootDir>/test/support/setupE2e.ts'],
      globalSetup: '<rootDir>/test/support/globalSetupDb.ts',
    },
    // The real sandbox of a payment provider: off unless npm run test:sandbox turns it on (automation/Sandbox.ts)
    ...(process.env.TENSHI_SANDBOX === '1' ? [{
      ...base,
      displayName: 'sandbox',
      testMatch: ['<rootDir>/test/sandbox/**/*.test.ts'],
      setupFiles: ['<rootDir>/test/support/setupSandbox.ts'],
    }] : []),
  ],
};
