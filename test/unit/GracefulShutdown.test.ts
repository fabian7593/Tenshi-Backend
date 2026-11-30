import { EventEmitter } from 'events';
import { gracefulShutdown, onShutdownRequest, signalReady } from '@TenshiJS/utils/GracefulShutdown';

function parts(overrides: Record<string, any> = {}) {
    const steps: string[] = [];
    const exits: number[] = [];
    return {
        steps, exits,
        value: {
            stopJobs: async () => { steps.push('jobs'); },
            closeServer: async () => { steps.push('server'); },
            closeDatabase: async () => { steps.push('database'); },
            exit: (code: number) => { exits.push(code); },
            log: () => undefined,
            ...overrides,
        },
    };
}

describe('graceful shutdown', () => {
    it('stops the jobs, then the server, then the database, and exits once', async () => {
        const p = parts();
        const shutdown = gracefulShutdown(p.value);
        await shutdown('SIGTERM');
        await shutdown('SIGINT');
        expect(p.steps).toEqual(['jobs', 'server', 'database']);
        expect(p.exits).toEqual([0]);
    });

    it('exits with the code given (an unexpected error) or 1 when a step fails', async () => {
        const failing = parts({ closeServer: async () => { throw new Error('stuck'); } });
        await gracefulShutdown(failing.value)('SIGTERM');
        expect(failing.exits).toEqual([1]);

        const crash = parts();
        await gracefulShutdown(crash.value)('uncaughtException', 1);
        expect(crash.exits).toEqual([1]);
    });

    it('exits anyway at the deadline when something hangs', async () => {
        jest.useFakeTimers();
        try {
            const hanging = parts({ closeServer: () => new Promise<void>(() => undefined), deadlineMs: 1000 });
            void gracefulShutdown(hanging.value)('SIGTERM');
            await Promise.resolve();
            jest.advanceTimersByTime(1001);
            expect(hanging.exits).toEqual([1]);
        } finally {
            jest.useRealTimers();
        }
    });

    it('says "ready" to PM2 only when there is an IPC channel', () => {
        const sent: string[] = [];
        expect(signalReady((message) => sent.push(message))).toBe(true);
        expect(sent).toEqual(['ready']);
        expect(signalReady(null)).toBe(false);
    });

    it('listens to SIGTERM, SIGINT and the "shutdown" message of PM2 on Windows', () => {
        const target = new EventEmitter() as any;
        const reasons: string[] = [];
        const remove = onShutdownRequest((reason) => reasons.push(reason), target);
        target.emit('SIGTERM');
        target.emit('SIGINT');
        target.emit('message', 'other');
        target.emit('message', 'shutdown');
        expect(reasons).toEqual(['SIGTERM', 'SIGINT', 'shutdown message']);
        remove();
        target.emit('SIGTERM');
        expect(reasons).toHaveLength(3);
    });
});
