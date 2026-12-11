import { PaymentError } from "tenshi/payments/PaymentErrors";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";

/*
    The HTTP calls to the payment providers, with the native fetch of Node (no SDK dependency) and a
    timeout. An error never carries the body of the request (it has keys and customer data), only the
    host, the status and the provider's error code.
*/

/** fetch, or a double with the same shape (tests). */
export type PaymentFetch = (input: string, init?: RequestInit) => Promise<Response>;

function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return "an invalid address";
    }
}

/** The error code a provider put in its JSON error answer (Stripe error.code, PayPal name, Tilopay type). */
function providerErrorCode(json: any): string {
    const code = json?.error?.code ?? json?.error?.type ?? json?.name ?? json?.error ?? json?.type;
    return typeof code === "string" && code !== "" ? ` (${code.slice(0, 60)})` : "";
}

export interface PaymentHttpRequest {
    method?: "GET" | "POST" | "DELETE";
    headers?: Record<string, string>;
    /** A JSON body (Content-Type application/json) */
    json?: unknown;
    /** A JSON body that is already text (sent byte for byte: a signed payload must not be re-serialized) */
    rawJson?: string;
    /** A form body (Content-Type application/x-www-form-urlencoded) */
    form?: Record<string, string>;
    timeoutMs: number;
    /** Name of the provider for the messages ("Stripe") */
    provider: string;
}

/**
 * Calls [url] and answers its JSON. The two kinds of failure are told apart:
 *   PaymentError("provider_error")        a clear refusal: the provider answered 4xx (declined,
 *                                         invalid, unauthorized...): it did NOT do the operation;
 *   PaymentError("provider_unavailable")  no clear answer: it cannot be reached, it timed out, it
 *                                         answered 5xx (or 408), or a 2xx that is not JSON: it may have
 *                                         done it, so the caller keeps the record "unknown" for the
 *                                         reconciliation (never "failed").
 */
export async function callProvider(url: string, request: PaymentHttpRequest, fetchImpl: PaymentFetch = fetch): Promise<any> {
    assertNotProbing("The payment providers");
    const headers: Record<string, string> = { Accept: "application/json", ...(request.headers ?? {}) };
    let body: string | undefined;
    if (request.rawJson !== undefined) {
        headers["Content-Type"] = "application/json";
        body = request.rawJson;
    } else if (request.json !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(request.json);
    } else if (request.form !== undefined) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
        body = new URLSearchParams(request.form).toString();
    }

    let response: Response;
    try {
        response = await fetchImpl(url, {
            method: request.method ?? (body === undefined ? "GET" : "POST"),
            headers, body, signal: AbortSignal.timeout(Math.max(1, request.timeoutMs)),
        });
    } catch (error: any) {
        const reason = error?.name === "TimeoutError" ? `no answer in ${request.timeoutMs} ms (PAYMENTS.TIMEOUT_MS)` : "it cannot be reached";
        throw new PaymentError("provider_unavailable", `${request.provider} at ${hostOf(url)} failed: ${reason}`);
    }

    const text = await response.text();
    let json: any = null;
    try {
        json = text === "" ? {} : JSON.parse(text);
    } catch {
        json = null;
    }
    if (!response.ok || json === null) {
        // A 4xx is a clear refusal; a 5xx, a 408 or a 2xx we cannot read leaves it unknown
        const clear = response.status >= 400 && response.status < 500 && response.status !== 408;
        throw Object.assign(new PaymentError(clear ? "provider_error" : "provider_unavailable",
            `${request.provider} at ${hostOf(url)} answered ${response.status}${providerErrorCode(json)}`), { httpStatus: response.status });
    }
    return json;
}

/** The value of a header of a webhook request (lower-case name; the first one when repeated). */
export function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string {
    const value = headers[name.toLowerCase()];
    return Array.isArray(value) ? String(value[0] ?? "") : String(value ?? "");
}

/** The JSON of a webhook body, or PaymentError("invalid_request"). */
export function parseJsonBody(rawBody: Buffer, provider: string): any {
    try {
        const parsed = JSON.parse(rawBody.toString("utf8"));
        if (parsed === null || typeof parsed !== "object") throw new Error("not an object");
        return parsed;
    } catch {
        throw new PaymentError("invalid_request", `The webhook body of ${provider} is not a JSON object`);
    }
}
