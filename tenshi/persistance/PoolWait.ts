/*
    How long the code waits for a connection of the pool when all of them are in use. The driver of MySQL and MariaDB waits without an
    end: if the ones in use also wait for something (a second connection, a service that does not answer), the whole process stops
    until somebody restarts it. With a limit the one that waits fails, its transaction is undone and its connection goes back.

    PostgreSQL has its own option (connectionTimeoutMillis) and SQL Server too (30 seconds by default).
*/

/** The same 50 seconds the database waits for a lock. */
export const POOL_WAIT_MS = 50_000;

type Done = (error: any, connection?: any) => void;

/** Puts the limit in the pool of mysql2. */
export function limitPoolWait(pool: { getConnection(done: Done): void }, waitMs: number = POOL_WAIT_MS): void {
    const take = pool.getConnection.bind(pool);
    pool.getConnection = (done: Done) => {
        let late = false;
        const timer = setTimeout(() => {
            late = true;
            done(Object.assign(new Error(`No connection to the database was free in ${waitMs / 1000} seconds: see DB.CONNECTION_LIMIT`), { code: "POOL_WAIT_TIMEOUT" }));
        }, waitMs);
        take((error, connection) => {
            // It came after the answer: back to the pool, for the next one
            if (late) return connection?.release();
            clearTimeout(timer);
            done(error, connection);
        });
    };
}
