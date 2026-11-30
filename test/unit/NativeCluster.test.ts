import cluster from 'cluster';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isPrimaryInstance } from '@TenshiJS/jobs/JobScheduler';

const { startNativeCluster, instanceCount } = require('../../scripts/native-cluster');

/*
    The cluster without pm2 (scripts/native-cluster.js and scripts/cluster.js): real workers of a tiny
    script, 2 of them with NODE_APP_INSTANCE 0 and 1, a worker that dies starts again, the shutdown and the
    reload are orderly, a worker that never starts is given up, and cluster.js picks pm2 when it is in the
    PATH and the native cluster when it is not.
*/

const WORKER = path.resolve(__dirname, '../support/clusterWorker.js');
const quiet = () => undefined;

/** Waits until [check] is true (polling), or fails after [ms]. */
async function until(check: () => boolean, ms = 8000): Promise<void> {
    const started = Date.now();
    while (!check()) {
        if (Date.now() - started > ms) throw new Error('timeout waiting for the cluster');
        await new Promise(resolve => setTimeout(resolve, 20));
    }
}

describe('the native cluster', () => {
    let running: any = null;
    const messages: any[] = [];
    const onMessage = (_worker: unknown, message: any) => { if (message && typeof message === 'object') messages.push(message); };

    beforeEach(() => { messages.length = 0; cluster.on('message', onMessage); });
    afterEach(async () => {
        cluster.off('message', onMessage);
        if (running) await running.shutdown();
        running = null;
    });

    it('starts the workers with NODE_APP_INSTANCE 0 and 1, and the jobs run only in the first one', async () => {
        running = startNativeCluster({ script: WORKER, instances: 2, log: quiet });
        expect(await running.ready).toBe(true);
        expect(running.workers().map((worker: any) => worker.index)).toEqual([0, 1]);
        await until(() => messages.length >= 2);
        const instances = messages.map(message => message.instance).sort();
        expect(instances).toEqual(['0', '1']);
        // JobScheduler decides by NODE_APP_INSTANCE: only worker 0 is the primary one
        expect(instances.map(instance => isPrimaryInstance({ NODE_APP_INSTANCE: instance }))).toEqual([true, false]);
    });

    it('starts a worker that dies again, with the same number', async () => {
        running = startNativeCluster({ script: WORKER, instances: 2, log: quiet, restartDelayMs: 10 });
        await running.ready;
        const before = running.workers();
        const victim = Object.values(cluster.workers ?? {}).find(worker => (worker as any).tenshiIndex === 1)!;
        victim.send('crash');
        await until(() => {
            const now = running!.workers();
            return now.length === 2 && now[1].pid !== before[1].pid;
        });
        expect(running.workers().map((worker: any) => worker.index)).toEqual([0, 1]);
        expect(running.workers()[0].pid).toBe(before[0].pid);
        await until(() => messages.filter(message => message.instance === '1').length >= 2);
    });

    it('ends in order: every worker finishes, nothing is started again', async () => {
        const exits: number[] = [];
        const onExit = (_worker: unknown, code: number) => exits.push(code);
        cluster.on('exit', onExit);
        try {
            running = startNativeCluster({ script: WORKER, instances: 2, log: quiet, restartDelayMs: 10 });
            await running.ready;
            await running.shutdown();
            expect(running.workers()).toEqual([]);
            expect(exits).toEqual([0, 0]);
            await new Promise(resolve => setTimeout(resolve, 100));
            expect(running.workers()).toEqual([]);
        } finally {
            cluster.off('exit', onExit);
        }
    });

    it('reloads the workers one by one: the new one is ready before the old one ends, and the numbers stay', async () => {
        const lines: string[] = [];
        running = startNativeCluster({ script: WORKER, instances: 2, log: (line: string) => lines.push(line) });
        await running.ready;
        const before = running.workers();
        expect(await running.reload()).toBe(true);
        const after = running.workers();
        expect(after.map((worker: any) => worker.index)).toEqual([0, 1]);
        expect(after.map((worker: any) => worker.pid).filter((pid: number) => before.some((old: any) => old.pid === pid))).toEqual([]);
        expect(lines.filter(line => line.includes('reloading worker'))).toHaveLength(2);
        // Nobody asked for a crash: no worker was started again by the "ended" path
        expect(lines.some(line => line.includes('ended'))).toBe(false);
    });

    it('does not reload while it is shutting down, nor twice at the same time', async () => {
        running = startNativeCluster({ script: WORKER, instances: 1, log: quiet });
        await running.ready;
        const first = running.reload();
        expect(await running.reload()).toBe(false);
        expect(await first).toBe(true);
        await running.shutdown();
        expect(await running.reload()).toBe(false);
    });

    it('gives up on a worker that never starts, and says so', async () => {
        const lines: string[] = [];
        // The worker of this test ends at once (CLUSTER_TEST_FAIL): it never says "ready"
        running = startNativeCluster({ script: WORKER, instances: 1, env: { CLUSTER_TEST_FAIL: '1' }, log: (line: string) => lines.push(line), restartDelayMs: 5, maxFastCrashes: 3, readyTimeoutMs: 2000 });
        await until(() => running.failed());
        expect(lines.some(line => line.includes('failed 3 times in a row'))).toBe(true);
        expect(running.workers()).toEqual([]);
    });

    it('needs the script of the workers, and counts the instances like ecosystem.config.js', () => {
        expect(() => startNativeCluster({})).toThrow('needs the script');
        expect(instanceCount({}, 8)).toBe(2);
        expect(instanceCount({ TENSHI_INSTANCES: '4' }, 8)).toBe(4);
        expect(instanceCount({ TENSHI_INSTANCES: 'max' }, 8)).toBe(8);
        expect(instanceCount({ TENSHI_INSTANCES: 'max' }, 0)).toBe(1);
        expect(instanceCount({ TENSHI_INSTANCES: 'many' }, 8)).toBe(2);
        expect(instanceCount({ TENSHI_INSTANCES: '0' }, 8)).toBe(2);
    });
});

describe('scripts/cluster.js: pm2 when it is installed, the native cluster when it is not', () => {
    const pidFile = path.join(os.tmpdir(), `tenshi-cluster-test-${process.pid}.pid`);
    let tools: any;
    let folder: string;

    beforeAll(() => {
        process.env.TENSHI_CLUSTER_PID_FILE = pidFile;
        tools = require('../../scripts/cluster');
    });
    beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tenshi-path-')); });
    afterEach(() => {
        fs.rmSync(folder, { recursive: true, force: true });
        fs.rmSync(pidFile, { force: true });
        jest.restoreAllMocks();
    });
    afterAll(() => { delete process.env.TENSHI_CLUSTER_PID_FILE; });

    const fake = (name: string) => {
        const file = path.join(folder, name);
        fs.writeFileSync(file, '#!/bin/sh\n');
        fs.chmodSync(file, 0o755);
        return file;
    };

    it('finds a program in the PATH (also its .cmd on Windows) and says null when it is not there', () => {
        const pm2 = fake('pm2');
        expect(tools.findExecutable('pm2', { PATH: folder }, 'linux')).toBe(pm2);
        expect(tools.findExecutable('pm2-runtime', { PATH: folder }, 'linux')).toBeNull();
        expect(tools.findExecutable('pm2', {}, 'linux')).toBeNull();
        const cmd = fake('pm2.cmd');
        expect(tools.findExecutable('pm2', { Path: folder, PATHEXT: '.EXE;.CMD' }, 'win32')).toBe(cmd);
        fs.mkdirSync(path.join(folder, 'dir'));
        expect(tools.findExecutable('dir', { PATH: folder }, 'linux')).toBeNull();
        if (process.platform !== 'win32') {
            fs.chmodSync(pm2, 0o644);
            expect(tools.findExecutable('pm2', { PATH: folder }, 'linux')).toBeNull();
        }
    });

    it('chooses pm2 when it is in the PATH (pm2-runtime for the foreground) and the native cluster when it is not', () => {
        const pm2 = fake('pm2');
        const runtime = fake('pm2-runtime');
        expect(tools.chooseMode('start', { PATH: folder }, 'linux')).toEqual({ mode: 'pm2', program: pm2 });
        expect(tools.chooseMode('runtime', { PATH: folder }, 'linux')).toEqual({ mode: 'pm2', program: runtime });
        expect(tools.chooseMode('start', { PATH: path.join(folder, 'empty') }, 'linux')).toEqual({ mode: 'native', program: null });
        expect(tools.chooseMode('start', { PATH: folder, TENSHI_CLUSTER_MODE: 'native' }, 'linux')).toEqual({ mode: 'native', program: null });
    });

    it('without pm2, status, stop and reload say what is going on (never a cryptic error)', () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        expect(tools.nativeAnswer('status')).toBe(0);
        expect(tools.nativeAnswer('stop')).toBe(1);
        expect(tools.nativeAnswer('reload')).toBe(1);
        const said = log.mock.calls.map(call => String(call[0])).join('\n');
        expect(said).toContain('not running');
        expect(said).toContain('npm i -g pm2');
    });

    it('a native cluster that is running answers status, and a stale pid file is ignored', () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        fs.writeFileSync(pidFile, String(process.pid));
        expect(tools.nativeAnswer('status')).toBe(0);
        expect(log.mock.calls.map(call => String(call[0])).join('\n')).toContain(`running (process ${process.pid})`);
        fs.writeFileSync(pidFile, '999999999');
        log.mockClear();
        expect(tools.nativeAnswer('status')).toBe(0);
        expect(log.mock.calls.map(call => String(call[0])).join('\n')).toContain('not running');
    });

    it('asks the running native cluster to reload (SIGUSR2) and to stop (SIGTERM), where signals exist', () => {
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const kill = jest.spyOn(process, 'kill').mockImplementation((() => true) as any);
        fs.writeFileSync(pidFile, String(process.pid));
        if (process.platform === 'win32') {
            expect(tools.nativeAnswer('reload')).toBe(1);
        } else {
            expect(tools.nativeAnswer('reload')).toBe(0);
            expect(kill).toHaveBeenCalledWith(process.pid, 'SIGUSR2');
            expect(tools.nativeAnswer('stop')).toBe(0);
            expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM');
        }
    });

    it('refuses an unknown command and asks for the build, with a clear message', async () => {
        const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(await tools.main(['dance'])).toBe(1);
        expect(error.mock.calls[0][0]).toContain('Unknown command "dance"');
    });

    it('npm run start:cluster without pm2: says it uses the native cluster, starts the workers and ends in order with SIGTERM', async () => {
        const output: string[] = [];
        const child = spawn(process.execPath, [path.resolve(__dirname, '../../scripts/cluster.js'), 'runtime'], {
            env: { ...process.env, TENSHI_CLUSTER_MODE: 'native', TENSHI_CLUSTER_SCRIPT: WORKER, TENSHI_INSTANCES: '2', TENSHI_CLUSTER_PID_FILE: pidFile },
        });
        child.stdout.on('data', chunk => output.push(String(chunk)));
        child.stderr.on('data', chunk => output.push(String(chunk)));
        const ended = new Promise<number | null>(resolve => child.on('exit', code => resolve(code)));
        try {
            await until(() => output.join('').includes('every worker is ready'), 15000);
            const said = output.join('');
            expect(said).toContain('pm2 not found in the PATH: native Node cluster with 2 workers');
            expect(said).toContain('npm i -g pm2');
            expect(fs.readFileSync(pidFile, 'utf8')).toBe(String(child.pid));
            if (process.platform !== 'win32') {
                child.kill('SIGTERM');
                expect(await ended).toBe(0);
                expect(fs.existsSync(pidFile)).toBe(false);
            }
        } finally {
            child.kill('SIGKILL');
        }
    }, 30000);
});