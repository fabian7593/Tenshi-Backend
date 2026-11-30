import http from "http";
import https from "https";
import net from "net";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";

/*
    One HTTP POST of the MCP client of Tenshi to an external server, with the limits a
    call to a server of somebody else needs (the same as the webhooks):
      - a timeout for the WHOLE call (connection, answer and body);
      - redirects are NOT followed: a 3xx is an error (a server of the allowlist could otherwise send
        the client, with its credentials, to a server that is not in the list);
      - at most [maxResponseBytes] of the answer are read: a bigger answer is an error;
      - the address is resolved by [lookup] (SsrfGuard.guardedLookup checks it at connect time).
*/

export interface McpHttpRequest {
    url: string;
    body: string;
    headers: Record<string, string>;
    timeoutMs: number;
    maxResponseBytes: number;
    lookup?: net.LookupFunction;
}

export interface McpHttpAnswer {
    status: number;
    /** The headers of the answer (lower case names) */
    headers: Record<string, string>;
    body: string;
}

/** The call could not be made or its answer cannot be used. */
export class McpTransportError extends Error {
    constructor(message: string, readonly timeout: boolean = false) {
        super(message);
        this.name = "McpTransportError";
    }
}

/** The headers of an answer as one text each. */
function headersOf(response: http.IncomingMessage): Record<string, string> {
    return Object.fromEntries(Object.entries(response.headers)
        .map(([name, value]) => [name.toLowerCase(), Array.isArray(value) ? value.join(", ") : String(value ?? "")]));
}

/** Sends [request] and resolves with the answer of the server (any status), or rejects with McpTransportError. */
export function postMcp(request: McpHttpRequest): Promise<McpHttpAnswer> {
    // The OpenAPI generator never reaches a server (see tenshi/openapi/RouteProbe.ts)
    assertNotProbing("The MCP client");
    return new Promise<McpHttpAnswer>((resolve, reject) => {
        let settled = false;
        const fail = (error: McpTransportError) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        };
        const url = new URL(request.url);
        const client = url.protocol === "https:" ? https : http;
        const outgoing = client.request(url, {
            method: "POST",
            headers: { ...request.headers, "Content-Length": String(Buffer.byteLength(request.body)) },
            lookup: request.lookup,
        }, (response) => {
            const status = response.statusCode ?? 0;
            if (status >= 300 && status < 400) {
                response.resume();
                fail(new McpTransportError(`The MCP server answered ${status}: redirects are not followed`));
                return;
            }
            const chunks: Buffer[] = [];
            let size = 0;
            response.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > request.maxResponseBytes) {
                    response.destroy();
                    fail(new McpTransportError(`The answer of the MCP server is bigger than ${request.maxResponseBytes} bytes (MCP.CLIENT.MAX_RESPONSE_BYTES)`));
                    return;
                }
                chunks.push(chunk);
            });
            response.on("end", () => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve({ status, headers: headersOf(response), body: Buffer.concat(chunks).toString("utf8") });
            });
            response.on("error", (error) => fail(new McpTransportError(String(error?.message ?? error).slice(0, 300))));
        });
        const timer = setTimeout(() => {
            outgoing.destroy();
            fail(new McpTransportError(`The MCP server did not answer in ${request.timeoutMs} ms`, true));
        }, request.timeoutMs);
        outgoing.on("error", (error: any) => fail(new McpTransportError(String(error?.message ?? error).slice(0, 300))));
        outgoing.end(request.body);
    });
}
