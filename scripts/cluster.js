/**
 * The cluster of Tenshi: several processes of the compiled app that share the port. It uses pm2 when
 * pm2 is installed (globally: `npm i -g pm2`, found in the PATH) and, when it is not, the native
 * cluster of Node (scripts/native-cluster.js, no dependency). pm2 is not a dependency of Tenshi.
 *
 *   npm run start:cluster             pm2: start ecosystem.config.js in the background
 *                                     native: run the cluster in this terminal (Ctrl+C ends it in order)
 *   npm run start:cluster:foreground  pm2-runtime / native: in the foreground (Docker, systemd)
 *   npm run cluster:reload            replace the processes one by one, without downtime
 *   npm run cluster:status            pm2 list / native: is it running
 *   npm run cluster:stop              stop and remove the processes
 *
 * TENSHI_CLUSTER_MODE=native forces the native cluster even if pm2 is installed. The app must be built
 * first (npm run build). The native cluster writes its process id in .tenshi-cluster.pid so that
 * reload (SIGUSR2, not on Windows), status and stop can find it.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { startNativeCluster, instanceCount } = require('./native-cluster');

const root = path.resolve(__dirname, '..');
const ecosystem = path.join(root, 'ecosystem.config.js');
const serverScript = process.env.TENSHI_CLUSTER_SCRIPT || path.join(root, 'build', 'src', 'server.js');
const pidFile = process.env.TENSHI_CLUSTER_PID_FILE || path.join(root, '.tenshi-cluster.pid');
const COMMANDS = ['start', 'runtime', 'reload', 'status', 'stop'];
const INSTALL_PM2 = 'Install it with "npm i -g pm2" to use pm2 instead.';

/** The full path of the program [name] in the PATH (on Windows with its .cmd/.exe), or null. */
function findExecutable(name, env = process.env, platform = process.platform) {
    const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
    // On Windows the npm bin folder has pm2 (a shell script that cannot run), pm2.cmd and pm2.ps1: the ones of PATHEXT first
    const extensions = platform === 'win32' ? [...String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(Boolean), ''] : [''];
    for (const dir of dirs) {
        for (const extension of extensions) {
            const file = path.join(dir, name + extension);
            try {
                if (!fs.statSync(file).isFile()) continue;
                if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
                return file;
            } catch {
                // not here: the next one
            }
        }
    }
    return null;
}

/** pm2 or native for [command]: pm2 (pm2-runtime for "runtime") when it is in the PATH, native otherwise. */
function chooseMode(command, env = process.env, platform = process.platform) {
    if (env.TENSHI_CLUSTER_MODE === 'native') return { mode: 'native', program: null };
    const program = findExecutable(command === 'runtime' ? 'pm2-runtime' : 'pm2', env, platform);
    return program ? { mode: 'pm2', program } : { mode: 'native', program: null };
}

/** Runs the program of pm2 with [args]; returns its exit code. */
function runPm2(program, args) {
    const env = { ...process.env, PM2_HOME: process.env.PM2_HOME || path.join(root, '.pm2') };
    const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(program);
    const result = spawnSync(shell ? `"${program}"` : program, args, { cwd: root, env, stdio: 'inherit', shell });
    return result.status ?? 1;
}

/** The process id the native cluster wrote, if that process is alive. */
function runningNativePid() {
    try {
        const pid = parseInt(fs.readFileSync(pidFile, 'utf8'), 10);
        process.kill(pid, 0);
        return pid;
    } catch {
        return null;
    }
}

/** Runs the native cluster in this process until it is asked to end. Returns a promise of the exit code. */
function runNative(options = {}) {
    const instances = options.instances ?? instanceCount();
    console.log(`[tenshi-cluster] pm2 not found in the PATH: native Node cluster with ${instances} workers. ${INSTALL_PM2}`);
    const running = runningNativePid();
    if (running !== null && running !== process.pid) {
        console.error(`The native cluster is already running (process ${running}). Stop it first: npm run cluster:stop`);
        return Promise.resolve(1);
    }
    const cluster = startNativeCluster({ script: serverScript, instances, env: process.env });
    try {
        fs.writeFileSync(pidFile, String(process.pid));
    } catch (error) {
        console.log(`[tenshi-cluster] the process id could not be written in ${pidFile}: reload, status and stop will not find this cluster (${error.code || error.message})`);
    }
    return new Promise(resolve => {
        const finish = async code => {
            await cluster.shutdown();
            fs.rmSync(pidFile, { force: true });
            resolve(code);
        };
        for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { console.log(`[tenshi-cluster] ${signal}: ending the workers in order`); void finish(0); });
        // SIGUSR2 does not exist on Windows
        if (process.platform !== 'win32') process.on('SIGUSR2', () => void cluster.reload());
        cluster.ready.then(ok => console.log(ok ? '[tenshi-cluster] every worker is ready' : '[tenshi-cluster] a worker did not say ready in time: see the log of the app'));
        const watch = setInterval(() => {
            if (cluster.failed()) { clearInterval(watch); console.error('[tenshi-cluster] no worker could start'); void finish(1); }
        }, 500);
        watch.unref();
    });
}

/** What the commands that need pm2 say when it is not installed (the native cluster has no daemon). */
function nativeAnswer(command) {
    const pid = runningNativePid();
    if (command === 'status') {
        console.log(pid === null ? 'Native cluster: not running (pm2 is not installed).' : `Native cluster: running (process ${pid}).`);
        console.log(INSTALL_PM2);
        return 0;
    }
    if (pid === null) {
        console.log(`Native cluster: not running, nothing to ${command}. pm2 is not installed. ${INSTALL_PM2}`);
        return 1;
    }
    if (command === 'stop') {
        process.kill(pid, process.platform === 'win32' ? undefined : 'SIGTERM');
        console.log(`Native cluster: stop asked to process ${pid}.`);
        return 0;
    }
    // reload
    if (process.platform === 'win32') {
        console.log('The native cluster cannot reload on Windows (no signals between processes): stop it with Ctrl+C and start it again, or install pm2 ("npm i -g pm2").');
        return 1;
    }
    process.kill(pid, 'SIGUSR2');
    console.log(`Native cluster: reload asked to process ${pid} (the workers are replaced one by one).`);
    return 0;
}

/** Runs [argv] (the command); returns the exit code. */
async function main(argv) {
    const command = argv[0] || 'start';
    if (!COMMANDS.includes(command)) {
        console.error(`Unknown command "${command}": ${COMMANDS.join(', ')}`);
        return 1;
    }
    if ((command === 'start' || command === 'runtime') && !fs.existsSync(serverScript)) {
        console.error('Build the app first: npm run build');
        return 1;
    }
    const { mode, program } = chooseMode(command);
    if (mode === 'native') {
        return command === 'start' || command === 'runtime' ? runNative() : nativeAnswer(command);
    }
    console.log(`[tenshi-cluster] using pm2 (${program})`);
    switch (command) {
        case 'start': return runPm2(program, ['start', ecosystem, '--update-env']);
        case 'runtime': return runPm2(program, ['start', ecosystem]);
        case 'reload': return runPm2(program, ['reload', ecosystem, '--update-env']);
        case 'status': return runPm2(program, ['list']);
        default: {
            const status = runPm2(program, ['delete', process.env.TENSHI_PM2_NAME || 'tenshi']);
            runPm2(program, ['kill']);
            return status;
        }
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).then(code => process.exit(code), error => {
        console.error(`The cluster could not run: ${error && error.message ? error.message : error}`);
        process.exit(1);
    });
}

module.exports = { findExecutable, chooseMode, nativeAnswer, runNative, main };
