import http from "http";
import https from "https";
import net from "net";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";

/*
    One HTTP POST of a webhook, with the limits a sender to unknown servers needs:
      - a timeout for the whole call (WEBHOOKS.TIMEOUT_MS);
      - redirects are NOT followed (a 3xx counts as a failure: it could point to a private address);
      - only the first WEBHOOKS.MAX_RESPONSE_BYTES of the answer are read and kept;
      - the address is resolved by [lookup] (SsrfGuard.guardedLookup checks it at connect time).
    It never throws: the result says what happened.
*/

export interface WebhookSendRequest {
    url: string;
    body: string;
    headers: Record<string, string>;
    timeoutMs: number;
    maxResponseBytes: number;
    lookup?: net.LookupFunction;
}

export interface WebhookSendResult {
    /** true for an answer 2xx */
    ok: boolean;
    /** HTTP status (null: no answer) */
    status: number | null;
    durationMs: number;
    /** The start of the answer (cut at maxResponseBytes) */
    body: string | null;
    /** Why it failed (null when ok) */
    error: string | null;
}

export function sendWebhook(request: WebhookSendRequest): Promise<WebhookSendResult> {
    // The OpenAPI generator probes routes: it never delivers a webhook (this is the door to the network)
    assertNotProbing("The webhook delivery");
    const started = Date.now();
    return new Promise<WebhookSendResult>((resolve) => {
        let settled = false;
        const finish = (result: Omit<WebhookSendResult, "durationMs">) => {
            if (settled) return;
            settled = true;
            resolve({ ...result, durationMs: Date.now() - started });
        };

        let url: URL;
        try {
            url = new URL(request.url);
        } catch {
            return finish({ ok: false, status: null, body: null, error: "invalid URL" });
        }
        const client = url.protocol === "https:" ? https : http;
        const outgoing = client.request(url, {
            method: "POST",
            headers: { ...request.headers, "Content-Length": String(Buffer.byteLength(request.body)) },
            lookup: request.lookup,
            timeout: request.timeoutMs,
        }, (response) => {
            const chunks: Buffer[] = [];
            let size = 0;
            const status = response.statusCode ?? 0;
            const complete = () => {
                const body = Buffer.concat(chunks).subarray(0, request.maxResponseBytes).toString("utf8");
                const ok = status >= 200 && status < 300;
                const error = ok ? null : status >= 300 && status < 400 ? `answered ${status} (redirects are not followed)` : `answered ${status}`;
                finish({ ok, status, body, error });
            };
            response.on("data", (chunk: Buffer) => {
                if (size < request.maxResponseBytes) chunks.push(chunk);
                size += chunk.length;
                // Enough read: the rest of a big answer is not needed
                if (size >= request.maxResponseBytes) {
                    complete();
                    response.destroy();
                }
            });
            response.on("end", complete);
            response.on("error", complete);
        });
        outgoing.on("timeout", () => {
            outgoing.destroy(new Error(`no answer in ${request.timeoutMs} ms (WEBHOOKS.TIMEOUT_MS)`));
        });
        outgoing.on("error", (error: any) => finish({ ok: false, status: null, body: null, error: String(error?.message ?? error).slice(0, 300) }));
        outgoing.end(request.body);
    });
}
