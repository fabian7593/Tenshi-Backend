import http from 'http';
import { AddressInfo } from 'net';

/*
    npm run load: a small load test of the API, with autocannon, with no external service.

    It measures three things and prints the requests per second and the latency (p50, p95 and p99, in
    milliseconds) of each one:

        health   GET /health      the cheapest route: no database, no JWT (the floor of the server)
        login    POST /auth/login a real login with the super admin of the configuration (bcrypt and the database)
        list     GET <list path>  an authenticated listing (default /user/get_all)

    By default it starts the app inside this process on a free port (the database of the configuration:
    point it to a test database, never to production) and, when it ends, removes the sessions, audit rows and
    revoked tokens that the logins of the run created. With --url it measures an app that is already running
    (it removes nothing there: every login of the run leaves a session row, and the login is then skipped
    unless you pass --with-login). The suite never runs it.

        npm run load -- [--duration 5] [--connections 10] [--list /user/get_all] [--only health,login,list]
                        [--url http://127.0.0.1:3000] [--with-login] [--json]

    The credentials are the ones of the configuration (SUPER_ADMIN, SERVER.SECRET_API_KEY); they are only
    sent to the app being measured and never printed.
*/

interface LoadOptions {
    url: string | null;
    duration: number;
    connections: number;
    list: string;
    only: string[];
    withLogin: boolean;
    json: boolean;
}

/** One measured route. */
export interface LoadResult {
    name: string;
    requests: number;
    errors: number;
    non2xx: number;
    requestsPerSecond: number;
    latencyMs: { p50: number; p95: number; p99: number; max: number };
}

/** The value after a flag ("--duration 5"), or the fallback. */
function flagValue(args: string[], name: string, fallback: string): string {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback;
}

/** The options of the command line. */
export function parseLoadOptions(args: string[]): LoadOptions {
    const number = (name: string, fallback: number) => {
        const value = Number(flagValue(args, name, String(fallback)));
        return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
    };
    return {
        url: args.includes('--url') ? flagValue(args, '--url', '').replace(/\/+$/, '') : null,
        duration: number('--duration', 5),
        connections: number('--connections', 10),
        list: flagValue(args, '--list', '/user/get_all'),
        only: flagValue(args, '--only', 'health,login,list').split(',').map(item => item.trim()).filter(Boolean),
        withLogin: args.includes('--with-login'),
        json: args.includes('--json'),
    };
}

/** The percentile [p] (0-100) of the sorted [values], by the nearest-rank method (0 when there are none). */
export function percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
    return sorted[Math.min(sorted.length, rank) - 1];
}

/** A table of the results as text. */
export function formatResults(results: LoadResult[]): string {
    const rows = results.map(result => [
        result.name, String(result.requests), result.requestsPerSecond.toFixed(1), result.latencyMs.p50.toFixed(1),
        result.latencyMs.p95.toFixed(1), result.latencyMs.p99.toFixed(1), result.latencyMs.max.toFixed(1), `${result.errors}/${result.non2xx}`,
    ]);
    const header = ['route', 'requests', 'req/s', 'p50 ms', 'p95 ms', 'p99 ms', 'max ms', 'errors/non-2xx'];
    const widths = header.map((title, index) => Math.max(title.length, ...rows.map(row => row[index].length)));
    const line = (cells: string[]) => cells.map((cell, index) => cell.padStart(widths[index])).join('  ');
    return [line(header), ...rows.map(line)].join('\n');
}

/** Runs autocannon against one request and gathers the exact latency of every response. */
async function measure(name: string, request: Record<string, unknown>, options: LoadOptions): Promise<LoadResult> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-var-requires
    const autocannon = require('autocannon');
    const times: number[] = [];
    let non2xx = 0;
    const result: any = await new Promise((resolve, reject) => {
        const instance = autocannon({ connections: options.connections, duration: options.duration, ...request }, (error: Error | null, outcome: any) => (error ? reject(error) : resolve(outcome)));
        // The latency of each response in milliseconds: the exact p95 (autocannon's own table has no p95)
        instance.on('response', (_client: unknown, statusCode: number, _bytes: number, responseTime: number) => {
            times.push(responseTime);
            if (statusCode < 200 || statusCode >= 300) non2xx++;
        });
    });
    times.sort((a, b) => a - b);
    return {
        name, requests: times.length, errors: Number(result.errors ?? 0) + Number(result.timeouts ?? 0), non2xx,
        requestsPerSecond: Number(result.requests?.average ?? 0),
        latencyMs: { p50: percentile(times, 50), p95: percentile(times, 95), p99: percentile(times, 99), max: times.length > 0 ? times[times.length - 1] : 0 },
    };
}

/** Starts the app of the configuration on a free port; returns its address and how to stop it and clean up. */
async function startInProcess(): Promise<{ base: string; stop: () => Promise<void> }> {
    // One address, many requests: the limiter has its own tests. Nothing leaves the machine
    process.env.TENSHI__SERVER__RATE_LIMIT__ENABLED ??= 'false';
    process.env.TENSHI__LOG__LOG_FILE ??= 'false';
    process.env.TENSHI__JOBS__ENABLED ??= 'false';
    const startedAt = new Date(Date.now() - 5000);
    const { createApp } = await import('@TenshiJS/app/App');
    const { Database } = await import('@TenshiJS/persistance/TypeORMConnection');
    const app = await createApp();
    const server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return {
        base,
        stop: async () => {
            await new Promise<void>(resolve => server.close(() => resolve()));
            const ds = await Database.getInstance();
            // What the logins of the run left: their sessions, audit rows and revoked tokens
            await ds.query('DELETE FROM user_sessions WHERE created_date >= ?', [startedAt]);
            await ds.query('DELETE FROM audit_logs WHERE created_date >= ?', [startedAt]);
            await ds.query('DELETE FROM tenshi_revoked_tokens WHERE revoked_at >= ?', [startedAt]);
            await ds.query('DELETE FROM auth_tickets WHERE created_date >= ?', [startedAt]);
            await ds.query('DELETE FROM logs WHERE created_date >= ?', [startedAt]);
            await Database.closeConnection();
        },
    };
}

/** The credentials of the configuration (never printed). */
async function configuredCredentials(): Promise<{ apiKey: string; email: string; password: string }> {
    const { default: ConfigManager } = await import('@TenshiJS/config/ConfigManager');
    const config = ConfigManager.getInstance().getConfig();
    return { apiKey: String(config.SERVER.SECRET_API_KEY ?? ''), email: String(config.SUPER_ADMIN.USER_EMAIL ?? ''), password: String(config.SUPER_ADMIN.PASSWORD ?? '') };
}

/** Runs the scenarios and prints them. */
export async function runLoad(args: string[]): Promise<LoadResult[]> {
    const options = parseLoadOptions(args);
    const owned = options.url === null;
    const running = owned ? await startInProcess() : { base: options.url as string, stop: async () => undefined };
    const results: LoadResult[] = [];
    try {
        const { apiKey, email, password } = await configuredCredentials();
        const headers: Record<string, string> = { 'x-api-key': apiKey, 'content-type': 'application/json' };
        const login = async (): Promise<string> => {
            const answer = await fetch(`${running.base}/auth/login`, { method: 'POST', headers, body: JSON.stringify({ email, password }) });
            const body: any = await answer.json().catch(() => ({}));
            if (!answer.ok || !body?.data?.access_token) throw new Error(`The login of the configuration failed (status ${answer.status}): is the super admin created (npm run setup)?`);
            return String(body.data.access_token);
        };

        if (options.only.includes('health')) {
            results.push(await measure('GET /health', { url: `${running.base}/health` }, options));
        }
        if (options.only.includes('login') && (owned || options.withLogin)) {
            results.push(await measure('POST /auth/login', { url: `${running.base}/auth/login`, method: 'POST', headers, body: JSON.stringify({ email, password }) }, options));
        }
        if (options.only.includes('list')) {
            const token = await login();
            results.push(await measure(`GET ${options.list}`, { url: `${running.base}${options.list}`, headers: { ...headers, authorization: `Bearer ${token}` } }, options));
        }
    } finally {
        await running.stop();
    }
    console.log(options.json ? JSON.stringify(results, null, 2) : formatResults(results));
    return results;
}

if (require.main === module) {
    runLoad(process.argv.slice(2)).then(() => process.exit(0), (error: Error) => {
        console.error(`The load test failed: ${error.message}`);
        process.exit(1);
    });
}
