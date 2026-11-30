/**
 * PM2 in cluster mode: several Node processes share the port (npm run start:cluster).
 *
 * pm2 is not a dependency of Tenshi (it is AGPL-3.0): install it globally with  npm i -g pm2  to use this file.
 * Without pm2, scripts/cluster.js starts the native cluster of Node (scripts/native-cluster.js) instead.
 *
 * Every process is the compiled app (npm run build first). The shared state lives in the database,
 * so any process can answer any request: token revocation (JWT.REVOCATION_STORE "database"), and the
 * rate limit with SERVER.RATE_LIMIT.STORE "database". Scheduled jobs run only in the first process.
 * The migrations run before (npm run migration:run:prod), or with DB.MIGRATIONS_RUN=true (one process
 * at a time, with a lock).
 *
 * Reload without downtime: npm run cluster:reload. PM2 starts a new process, waits for its "ready"
 * (sent when it listens, src/server.ts), sends the new requests to it and then asks the old one to end;
 * the old one finishes its requests (SERVER.SHUTDOWN_TIMEOUT_MS) and closes the pool.
 *
 * Environment:
 *   TENSHI_INSTANCES   number of processes (default 2; "max" = one per CPU)
 *   TENSHI_ENV (the file of the environment), TENSHI_CONFIG, NODE_ENV and the TENSHI_* overrides are passed to the processes as they are.
 */
/** Number of processes: TENSHI_INSTANCES ("max" = one per CPU), 2 by default. */
function instanceCount() {
    const value = process.env.TENSHI_INSTANCES;
    if (value === 'max') {
        return 'max';
    }
    const parsed = parseInt(value || '2', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 2;
}

const instances = instanceCount();

module.exports = {
    apps: [
        {
            name: process.env.TENSHI_PM2_NAME || 'tenshi',
            cwd: __dirname,
            script: 'build/src/server.js',
            exec_mode: 'cluster',
            instances,
            // The new process says "ready" when it listens; without it in 30 s PM2 goes on anyway
            wait_ready: true,
            listen_timeout: 30000,
            // The old one has SERVER.SHUTDOWN_TIMEOUT_MS (15 s) to end on its own; then PM2 kills it
            kill_timeout: 20000,
            // Windows has no signals between processes: PM2 sends a "shutdown" message instead
            shutdown_with_message: process.platform === 'win32',
            max_memory_restart: process.env.TENSHI_MAX_MEMORY || '512M',
            time: true,
        },
    ],
};
