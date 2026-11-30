import { formatResults, parseLoadOptions, percentile } from '../../automation/Load';

/*
    The pure parts of npm run load (automation/Load.ts): the command line, the exact percentiles and the
    table. The load itself needs a running app and is never part of the suite.
*/

describe('npm run load: options, percentiles and table', () => {
    it('reads the flags and falls back to safe defaults', () => {
        expect(parseLoadOptions([])).toEqual({ url: null, duration: 5, connections: 10, list: '/user/get_all', only: ['health', 'login', 'list'], withLogin: false, json: false });
        expect(parseLoadOptions(['--url', 'http://127.0.0.1:3000/', '--duration', '2', '--connections', '4', '--list', '/x/get_all', '--only', 'health, list', '--with-login', '--json']))
            .toEqual({ url: 'http://127.0.0.1:3000', duration: 2, connections: 4, list: '/x/get_all', only: ['health', 'list'], withLogin: true, json: true });
        // A number that is not positive, or a flag without its value, is the default
        expect(parseLoadOptions(['--duration', '-3', '--connections', 'many']).duration).toBe(5);
        expect(parseLoadOptions(['--connections']).connections).toBe(10);
    });

    it('computes the percentile by nearest rank (0 when there is nothing)', () => {
        const values = Array.from({ length: 100 }, (_, index) => index + 1);
        expect(percentile(values, 50)).toBe(50);
        expect(percentile(values, 95)).toBe(95);
        expect(percentile(values, 99)).toBe(99);
        expect(percentile(values, 100)).toBe(100);
        expect(percentile([7], 99)).toBe(7);
        expect(percentile([], 50)).toBe(0);
    });

    it('prints one aligned row per route', () => {
        const text = formatResults([{ name: 'GET /health', requests: 4744, errors: 0, non2xx: 0, requestsPerSecond: 1581.3, latencyMs: { p50: 4.7, p95: 7.5, p99: 10.3, max: 34.6 } }]);
        const [header, row] = text.split('\n');
        expect(header).toContain('p95 ms');
        expect(row).toContain('GET /health');
        expect(row).toContain('1581.3');
        expect(row).toContain('0/0');
        expect(header.length).toBe(row.length);
    });
});
