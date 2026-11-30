import http from 'http';
import { AddressInfo } from 'net';

/*
    A fake external MCP server for the tests: a Streamable HTTP endpoint on 127.0.0.1 with a
    random port, inside the test process. Nothing leaves the machine. It answers initialize,
    notifications/initialized, tools/list and tools/call, as JSON or as Server-Sent Events, and keeps
    every request it received (method, headers, body) so a test can check what Tenshi sent, or that
    Tenshi sent nothing at all.
*/

export interface FakeMcpTool {
    name: string;
    description?: string;
    inputSchema?: Record<string, unknown>;
}

export interface FakeMcpRequest {
    method: string;
    headers: http.IncomingHttpHeaders;
    body: any;
}

export interface FakeMcpServerOptions {
    tools?: FakeMcpTool[];
    /** What tools/call answers (default: a text with the name and the arguments) */
    onCall?: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
    /** Answer as Server-Sent Events instead of JSON */
    sse?: boolean;
    /** The Authorization header (or the value of [authHeader]) the server wants; anything else is a 401 */
    requireAuth?: { header: string; value: string };
}

export class FakeMcpServer {
    readonly requests: FakeMcpRequest[] = [];
    private server: http.Server | null = null;

    constructor(public options: FakeMcpServerOptions = {}) {}

    /** Starts it and answers its URL (http://127.0.0.1:<port>/mcp). */
    async start(): Promise<string> {
        this.server = http.createServer((req, res) => this.handle(req, res));
        await new Promise<void>(resolve => this.server!.listen(0, '127.0.0.1', () => resolve()));
        return this.url();
    }

    url(): string {
        return `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}/mcp`;
    }

    async stop(): Promise<void> {
        if (!this.server) return;
        await new Promise<void>(resolve => this.server!.close(() => resolve()));
        this.server = null;
    }

    /** The JSON-RPC methods received, in order. */
    methods(): string[] {
        return this.requests.map(request => request.body?.method);
    }

    /** The tools/call requests received. */
    calls(): Array<{ name: string; arguments: Record<string, unknown>; headers: http.IncomingHttpHeaders; meta: unknown }> {
        return this.requests.filter(request => request.body?.method === 'tools/call')
            .map(request => ({ name: request.body.params.name, arguments: request.body.params.arguments, headers: request.headers, meta: request.body.params._meta }));
    }

    private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
        let text = '';
        req.on('data', chunk => { text += chunk; });
        req.on('end', () => {
            let body: any = null;
            try { body = JSON.parse(text); } catch { body = null; }
            this.requests.push({ method: req.method ?? '', headers: req.headers, body });
            const auth = this.options.requireAuth;
            if (auth && req.headers[auth.header.toLowerCase()] !== auth.value) {
                res.writeHead(401, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'unauthorized' }));
                return;
            }
            if (!body || body.id === undefined) {
                // A notification
                res.writeHead(202);
                res.end();
                return;
            }
            this.answer(res, body.id, this.resultOf(body));
        });
    }

    private resultOf(body: any): Record<string, unknown> {
        switch (body.method) {
            case 'initialize':
                return { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } };
            case 'tools/list':
                return { tools: (this.options.tools ?? []).map(tool => ({ description: '', inputSchema: { type: 'object' }, ...tool })) };
            case 'tools/call': {
                const name = String(body.params?.name ?? '');
                const args = body.params?.arguments ?? {};
                return this.options.onCall ? this.options.onCall(name, args)
                    : { content: [{ type: 'text', text: `${name} ran with ${JSON.stringify(args)}` }] };
            }
            default:
                return { error: true };
        }
    }

    private answer(res: http.ServerResponse, id: unknown, result: Record<string, unknown>): void {
        const message = result.error === true
            ? { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }
            : { jsonrpc: '2.0', id, result };
        if (this.options.sse) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'fake-session-1' });
            res.end(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
            return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'fake-session-1' });
        res.end(JSON.stringify(message));
    }
}
