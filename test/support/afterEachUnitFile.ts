/**
 * After every unit test file: a repository built by a test (routes, modules, services) starts the database connection in
 * the background, and in the unit tests it fails at once (port 1, see testEnv.ts). Waiting for that start here keeps the
 * failure inside the file. Without it the start ends after Jest tore the file down, which prints "You are trying to
 * `require` a file after the Jest environment has been torn down" and makes Jest exit with code 1 although every test
 * passed.
 *
 * Required here, not imported at the top: a file that mocks the connection keeps its mock (and a mock without settled()
 * is skipped).
 */
afterAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const connection = require('@TenshiJS/persistance/TypeORMConnection');
    if (typeof connection?.Database?.settled === 'function') await connection.Database.settled();
});
