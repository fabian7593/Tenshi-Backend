/**
 * The native cluster of Tenshi: several processes of the app that share the port, with only the
 * `cluster` module of Node (no dependency). It is what `npm run start:cluster` uses when pm2 is not
 * installed (see scripts/cluster.js).
 *
 *   - N workers (TENSHI_INSTANCES, "max" = one per CPU, 2 by default);
 *   - every worker gets NODE_APP_INSTANCE = 0..N-1, so the scheduled jobs (tenshi/jobs/JobScheduler.ts)
 *     run only in the first one, the same as with pm2;
 *   - a worker that dies is started again with the same number (waiting longer each time while it keeps
 *     failing at once, and giving up after a few tries);
 *   - an orderly shutdown (the workers finish their requests, see tenshi/utils/GracefulShutdown.ts);
 *   - a reload that replaces the workers one by one, each one only after the new one said "ready".
 */
'use strict';

const cluster = require('cluster');
const os = require('os');

/** Number of workers: TENSHI_INSTANCES ("max" = one per CPU), 2 by default. */
function instanceCount(env = process.env, cpus = os.cpus().length) {
    const value = env.TENSHI_INSTANCES;
    if (value === 'max') return Math.max(1, cpus);
    const parsed = parseInt(value || '2', 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 2;
}

/** Waits [ms] milliseconds. */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Starts the cluster. Options:
 *   script          the file every worker runs (required)
 *   instances       number of workers (default instanceCount())
 *   env             extra environment of the workers (NODE_APP_INSTANCE is always set)
 *   log             function that gets one line of text (default console.log)
 *   readyTimeoutMs  how long a new worker may take to say "ready" (30 s, like ecosystem.config.js)
 *   stopTimeoutMs   how long a worker may take to finish when it is asked to (20 s, like pm2's kill_timeout)
 *   restartDelayMs  the first wait before a dead worker is started again (doubles while it keeps failing)
 *   maxFastCrashes  a worker that dies this many times in a row within 5 s is not started again
 * Returns { ready, reload, shutdown, workers, instances, failed }.
 */
function startNativeCluster(options) {
    const {
        script,
        instances = instanceCount(),
        env = {},
        log = console.log,
        readyTimeoutMs = 30000,
        stopTimeoutMs = 20000,
        restartDelayMs = 500,
        maxFastCrashes = 5,
    } = options;
    if (!script) throw new Error('startNativeCluster needs the script of the workers');

    cluster.setupPrimary({ exec: script, args: [] });

    /** index (NODE_APP_INSTANCE) -> the worker that has it now */
    const slots = new Map();
    /** workers that were asked to end on purpose (a reload, a shutdown): their exit is not a crash */
    const retiring = new Set();
    const crashes = new Map();
    let stopping = false;
    let reloading = false;
    let failed = false;

    /** Waits for the message "ready" of [worker] (sent when it listens), its exit, or the timeout. */
    function waitReady(worker) {
        return new Promise(resolve => {
            const finish = value => {
                clearTimeout(timer);
                worker.off('message', onMessage);
                worker.off('exit', onExit);
                resolve(value);
            };
            const onMessage = message => { if (message === 'ready') finish(true); };
            const onExit = () => finish(false);
            const timer = setTimeout(() => finish(false), readyTimeoutMs);
            worker.on('message', onMessage);
            worker.on('exit', onExit);
        });
    }

    /** Starts the worker number [index]. */
    function fork(index) {
        const worker = cluster.fork({ ...env, NODE_APP_INSTANCE: String(index) });
        worker.tenshiIndex = index;
        worker.tenshiStartedAt = Date.now();
        slots.set(index, worker);
        worker.on('exit', (code, signal) => onExit(worker, code, signal));
        return worker;
    }

    function onExit(worker, code, signal) {
        if (retiring.has(worker)) {
            retiring.delete(worker);
            return;
        }
        const index = worker.tenshiIndex;
        if (slots.get(index) === worker) slots.delete(index);
        if (stopping) return;
        const lived = Date.now() - worker.tenshiStartedAt;
        const count = lived < 5000 ? (crashes.get(index) || 0) + 1 : 1;
        crashes.set(index, count);
        log(`[tenshi-cluster] worker ${index} (pid ${worker.process.pid}) ended (${signal || `code ${code}`}) after ${lived} ms`);
        if (count >= maxFastCrashes) {
            log(`[tenshi-cluster] worker ${index} failed ${count} times in a row: it is not started again. Check the log of the app.`);
            if (slots.size === 0) failed = true;
            return;
        }
        const wait = Math.min(restartDelayMs * 2 ** (count - 1), 10000);
        setTimeout(() => {
            if (stopping || slots.has(index)) return;
            log(`[tenshi-cluster] starting worker ${index} again`);
            fork(index);
        }, wait).unref();
    }

    /** Asks [worker] to end in order (it finishes its requests); kills it when it takes too long. */
    function stopWorker(worker) {
        retiring.add(worker);
        return new Promise(resolve => {
            if (worker.isDead()) return resolve();
            const timer = setTimeout(() => {
                log(`[tenshi-cluster] worker ${worker.tenshiIndex} did not end in ${stopTimeoutMs} ms: killed`);
                worker.process.kill('SIGKILL');
            }, stopTimeoutMs);
            worker.once('exit', () => { clearTimeout(timer); resolve(); });
            // Windows has no signals between processes: the app also ends when it gets the message "shutdown"
            if (process.platform === 'win32') worker.send('shutdown');
            else worker.process.kill('SIGTERM');
        });
    }

    const first = [];
    for (let index = 0; index < instances; index++) first.push(fork(index));
    const ready = Promise.all(first.map(waitReady)).then(results => results.every(Boolean));

    return {
        instances,
        /** Resolves (true when every first worker said "ready") */
        ready,
        /** One list entry per worker alive now: { index, pid } */
        workers: () => [...slots.entries()].sort((a, b) => a[0] - b[0]).map(([index, worker]) => ({ index, pid: worker.process.pid })),
        /** true when every worker kept failing at start: there is nothing left to run */
        failed: () => failed,
        /** Replaces the workers one by one: the new one is started and ready before the old one ends. */
        async reload() {
            if (stopping || reloading) return false;
            reloading = true;
            try {
                for (const index of [...slots.keys()].sort((a, b) => a - b)) {
                    const old = slots.get(index);
                    log(`[tenshi-cluster] reloading worker ${index}`);
                    const fresh = fork(index);
                    if (!(await waitReady(fresh))) log(`[tenshi-cluster] the new worker ${index} was not ready: the old one ends anyway`);
                    if (old) await stopWorker(old);
                }
                return true;
            } finally {
                reloading = false;
            }
        },
        /** Ends every worker in order and resolves when they are gone. */
        async shutdown() {
            if (stopping) return;
            stopping = true;
            await Promise.all([...slots.values()].map(stopWorker));
            slots.clear();
            await sleep(0);
        },
    };
}

module.exports = { instanceCount, startNativeCluster };
