import { IncomingMessage, ServerResponse } from "http";
import { Writable } from "stream";
import type { Application, Request } from "express";
import JWTObject from "tenshi/objects/JWTObject";

/*
    A request the application makes to ITSELF: it goes through every middleware and route of the
    Express app, without the network (: a tool of the MCP server of Tenshi runs its route this
    way, see tenshi/mcp/server).

        const answer = await requestInProcess(app, {
            method: "POST", path: "/ai/chat", body: { message: "Hello" },
            identity, ipAddress: "203.0.113.9", requestId,
        }, 120000);
        // answer.status = 200, answer.body = { status, data, info }

    The request carries an identity the caller ALREADY checked (the user of an MCP token). It is kept
    under a Symbol, which no header, body or query of a client can write, and StartMiddleware takes it
    in place of a JWT; the API key is not asked again (the outer request was the one that came from
    outside, and passed its own checks). Everything else is the same as any request: the permission of
    the route, the tenant of the identity, the credits, the DTO, the validations and the audit.
*/

/** Where the identity of a request in process is kept (a Symbol: nothing a client sends can set it). */
const IN_PROCESS_IDENTITY = Symbol("tenshi.inProcessIdentity");

/** The identity of [req] when the application made it to itself (null for every request from outside). */
export function inProcessIdentityOf(req: Request | IncomingMessage): JWTObject | null {
    return (req as any)[IN_PROCESS_IDENTITY] ?? null;
}

/** The request to make. */
export interface InProcessCall {
    method: string;
    /** The path with its parameters already in it ("/ai/conversations/12") */
    path: string;
    query?: Record<string, string>;
    /** The JSON body (already parsed: the body parser does not read it again) */
    body?: unknown;
    /** The identity of the request (the claims of a token, already checked by the caller) */
    identity: JWTObject;
    /** The address of the client of the outer request (the logs, the limits per IP) */
    ipAddress: string;
    /** The id of the outer request: the audit of both shares it */
    requestId?: string | null;
}

/** What the route answered. */
export interface InProcessAnswer {
    status: number;
    contentType: string;
    /** The JSON of the answer, or its text when it is not JSON */
    body: unknown;
}

/** The request id the middleware keeps (RequestIdMiddleware): letters, digits and . _ : - */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,64}$/;

/** A socket that writes nothing: the answer is read from the response itself. */
function nullSocket(ipAddress: string): Writable {
    const socket: any = new Writable({ write: (_chunk, _encoding, callback) => callback() });
    socket.remoteAddress = ipAddress;
    socket.encrypted = false;
    socket.setTimeout = () => socket;
    socket.setNoDelay = () => socket;
    socket.setKeepAlive = () => socket;
    return socket;
}

function toBuffer(chunk: unknown, encoding: unknown): Buffer {
    if (Buffer.isBuffer(chunk)) return chunk;
    return Buffer.from(String(chunk), typeof encoding === "string" ? encoding as BufferEncoding : "utf8");
}

/** The answer read from what the route wrote. */
function answerOf(response: ServerResponse, chunks: Buffer[]): InProcessAnswer {
    const contentType = String(response.getHeader("content-type") ?? "");
    const text = Buffer.concat(chunks).toString("utf8");
    let body: unknown = text;
    if (/json/i.test(contentType) && text !== "") {
        try {
            body = JSON.parse(text);
        } catch {
            body = text;
        }
    }
    return { status: response.statusCode, contentType, body };
}

/**
 * Runs [call] through [app] and resolves with its answer. Rejects when the route gives no answer in
 * [timeoutMs] (its late answer is then ignored).
 */
export function requestInProcess(app: Application, call: InProcessCall, timeoutMs: number): Promise<InProcessAnswer> {
    return new Promise<InProcessAnswer>((resolve, reject) => {
        const socket = nullSocket(call.ipAddress);
        const request: any = new IncomingMessage(socket as any);
        const query = new URLSearchParams(call.query ?? {}).toString();
        request.method = call.method.toUpperCase();
        request.url = query === "" ? call.path : `${call.path}?${query}`;
        request.httpVersion = "1.1";
        request.httpVersionMajor = 1;
        request.httpVersionMinor = 1;
        request.headers = {
            host: "tenshi.internal",
            "content-type": "application/json",
            "user-agent": "tenshi-in-process",
            ...(call.requestId && SAFE_REQUEST_ID.test(call.requestId) ? { "x-request-id": call.requestId } : {}),
        };
        // The body goes already parsed: express.json() skips a request without Content-Length nor
        // Transfer-Encoding (it has no bytes to read) and keeps the body that is already there
        request.body = call.body ?? {};
        request[IN_PROCESS_IDENTITY] = call.identity;
        request.push(null);

        const response = new ServerResponse(request);
        response.assignSocket(socket as any);
        const chunks: Buffer[] = [];
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error(`The route ${call.method.toUpperCase()} ${call.path} did not answer in ${timeoutMs} ms`));
        }, timeoutMs);
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(answerOf(response, chunks));
        };

        // What the route writes is kept, then written to the socket that throws it away
        const write = response.write.bind(response) as any;
        const end = response.end.bind(response) as any;
        (response as any).write = (chunk: unknown, encoding?: unknown, callback?: unknown) => {
            if (chunk !== undefined && chunk !== null && typeof chunk !== "function") chunks.push(toBuffer(chunk, encoding));
            return write(chunk, encoding, callback);
        };
        (response as any).end = (chunk?: unknown, encoding?: unknown, callback?: unknown) => {
            if (chunk !== undefined && chunk !== null && typeof chunk !== "function") chunks.push(toBuffer(chunk, encoding));
            const result = end(chunk, encoding, callback);
            finish();
            return result;
        };

        // No middleware answered (the app has a 404 and an error handler, so only when it is badly set up)
        (app as any).handle(request, response, (error?: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ status: error ? 500 : 404, contentType: "", body: null });
        });
    });
}
