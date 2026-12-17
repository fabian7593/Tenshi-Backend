import { AIError } from "tenshi/ai/AIErrors";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";
import { maskSecretsForLog } from "tenshi/utils/httpUtils";
import { ConcurrencyLimiter, sharedLimiter } from "tenshi/ai/http/ConcurrencyLimiter";
import { readLines } from "tenshi/ai/http/streamLines";
import { refusalOf, tellProviderRefusal } from "tenshi/ai/http/ProviderRefusal";

/*
    The HTTP calls of every real AI adapter, with the cross-cutting rules in one place:

     - a timeout per attempt (AI.TIMEOUT_MS), so a stuck provider never blocks a request forever;
     - retries with exponential backoff (AI.MAX_RETRIES, AI.RETRY_BASE_DELAY_MS) only for what can
       work a moment later: 429 and 5xx, and dropped connections. A 4xx is never retried (the same
       request would fail again) and neither is a timeout (it would multiply the waiting and the cost);
     - Retry-After of the provider is respected (up to 30 s);
     - at most AI.MAX_CONCURRENCY calls in flight per provider address (see ConcurrencyLimiter);
     - typed errors (AIError with a code) whose message never carries the API key nor the prompt.

    It uses the fetch of Node (no SDK of any provider): fewer dependencies and the same behavior
    for every provider.
*/

/** The part of a fetch Response the client uses (a test can pass a tiny object). */
export interface FetchResponseLike {
    ok: boolean;
    status: number;
    headers?: { get(name: string): string | null };
    text(): Promise<string>;
    /** The streamed body (only read by the streaming calls) */
    body?: unknown;
}

export interface FetchInitLike {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
}

export type FetchLike = (url: string, init: FetchInitLike) => Promise<FetchResponseLike>;

export interface AIHttpSettings {
    /** Name of the provider, for the error messages ("ollama", "openai"...) */
    provider: string;
    baseUrl: string;
    timeoutMs: number;
    maxRetries: number;
    retryBaseDelayMs: number;
    maxConcurrency: number;
    /** Values that must never appear in an error message or log (the API key) */
    secrets?: string[];
    /** A hint added when the provider cannot be reached ("is Ollama running?") */
    unreachableHint?: string;
    /** Tests: a fetch double and a sleep that does not wait */
    fetchImpl?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
}

/** Status codes that may work a moment later (529 = "overloaded" of Anthropic). */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504, 529]);

/** Network errors of a connection that dropped (worth one more try); "refused" and "not found" are not. */
const RETRYABLE_NETWORK = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]);

/** The longest wait between two attempts, whatever Retry-After says. */
const MAX_RETRY_DELAY_MS = 30_000;

/** Longest provider text kept in an error detail. */
const MAX_DETAIL_CHARS = 300;

const realSleep = (ms: number) => new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
});

export class AIHttpClient {
    private readonly fetchImpl: FetchLike;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly limiter: ConcurrencyLimiter;

    constructor(private readonly settings: AIHttpSettings) {
        this.fetchImpl = settings.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
        this.sleep = settings.sleep ?? realSleep;
        this.limiter = sharedLimiter(`${settings.provider}|${settings.baseUrl}`, settings.maxConcurrency);
    }

    /** The full address of [path] ("/api/chat" → "http://127.0.0.1:11434/api/chat"). */
    url(path: string): string {
        return `${this.settings.baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
    }

    /** POST a JSON body and read a JSON answer (with timeout, retries and the concurrency limit). */
    async postJson<T = any>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
        return this.limiter.run(() => this.withRetries(() => this.attemptJson<T>("POST", path, body, headers)));
    }

    /** GET a JSON answer (model lists, health checks). */
    async getJson<T = any>(path: string, headers: Record<string, string> = {}): Promise<T> {
        return this.limiter.run(() => this.withRetries(() => this.attemptJson<T>("GET", path, undefined, headers)));
    }

    /**
     * POST and read the streamed answer line by line ([onLine] gets each line). It is retried only
     * when it fails before the first line: after that, a retry would repeat text already delivered.
     * 3.1.6: when [stop] fires the reading ends quietly (no error, no retry): the caller keeps what came.
     */
    async postStream(path: string, body: unknown, headers: Record<string, string>, onLine: (line: string) => void,
                     stop?: AbortSignal): Promise<void> {
        if (stop?.aborted) return;
        return this.limiter.run(() => this.withRetries(() => this.attemptStream(path, body, headers, onLine, stop)));
    }

    //*************************************** */
    //   One attempt
    //*************************************** */

    private async attemptJson<T>(method: string, path: string, body: unknown, headers: Record<string, string>): Promise<T> {
        assertNotProbing("The AI providers");
        return this.withTimeout(async (signal) => {
            const response = await this.fetchImpl(this.url(path), this.init(method, body, headers, signal));
            const text = await response.text();
            if (!response.ok) {
                throw this.statusError(response.status, text, response.headers?.get?.("retry-after") ?? null);
            }
            return this.parseJson<T>(text);
        });
    }

    private async attemptStream(path: string, body: unknown, headers: Record<string, string>, onLine: (line: string) => void,
                                stop?: AbortSignal): Promise<void> {
        assertNotProbing("The AI providers");
        let delivered = false;
        try {
            await this.withTimeout(async (signal) => {
                const response = await this.fetchImpl(this.url(path), this.init("POST", body, headers, signal));
                if (!response.ok) {
                    throw this.statusError(response.status, await response.text(), response.headers?.get?.("retry-after") ?? null);
                }
                for await (const line of readLines(response.body)) {
                    if (stop?.aborted) break;
                    delivered = true;
                    onLine(line);
                }
            }, stop);
        } catch (error: any) {
            // 3.1.6: the person stopped it: what came is the answer (never an error, never a retry)
            if (stop?.aborted) return;
            if (delivered && error instanceof AIError && error.retryable) {
                // Part of the answer was already delivered: never repeat it
                throw new AIError(error.code, error.message, { provider: error.provider, status: error.status, detail: error.detail });
            }
            throw error;
        }
    }

    private init(method: string, body: unknown, headers: Record<string, string>, signal: AbortSignal): FetchInitLike {
        const init: FetchInitLike = { method, headers: { "Accept": "application/json", ...headers }, signal };
        if (body !== undefined) {
            init.headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(body);
        }
        return init;
    }

    /**
     * Runs [work] with an AbortSignal that fires after AI.TIMEOUT_MS, or when [stop] fires (3.1.6: the
     * connection to the provider is closed, so it stops generating); every failure becomes an AIError.
     */
    private async withTimeout<T>(work: (signal: AbortSignal) => Promise<T>, stop?: AbortSignal): Promise<T> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.settings.timeoutMs);
        timer.unref?.();
        const onStop = () => controller.abort();
        stop?.addEventListener("abort", onStop, { once: true });
        try {
            return await work(controller.signal);
        } catch (error) {
            throw this.toAIError(error);
        } finally {
            clearTimeout(timer);
            stop?.removeEventListener("abort", onStop);
        }
    }

    //*************************************** */
    //   Retries
    //*************************************** */

    private async withRetries<T>(attempt: () => Promise<T>): Promise<T> {
        for (let attemptNumber = 0; ; attemptNumber++) {
            try {
                return await attempt();
            } catch (error) {
                const aiError = this.toAIError(error);
                if (!aiError.retryable || attemptNumber >= this.settings.maxRetries) {
                    throw aiError;
                }
                await this.sleep(this.retryDelay(attemptNumber, aiError.retryAfterMs));
            }
        }
    }

    /**
     * Wait before the next attempt: Retry-After when the provider said it, otherwise
     * base x 2^attempt plus a small random part (so many clients do not retry at the same moment).
     */
    retryDelay(attemptNumber: number, retryAfterMs: number | null = null): number {
        if (retryAfterMs !== null && retryAfterMs >= 0) {
            return Math.min(MAX_RETRY_DELAY_MS, retryAfterMs);
        }
        const base = this.settings.retryBaseDelayMs * 2 ** attemptNumber;
        const jitter = Math.floor(Math.random() * this.settings.retryBaseDelayMs / 2);
        return Math.min(MAX_RETRY_DELAY_MS, base + jitter);
    }

    //*************************************** */
    //   Errors
    //*************************************** */

    private parseJson<T>(text: string): T {
        try {
            return JSON.parse(text) as T;
        } catch {
            throw new AIError("invalid_response", `The AI provider "${this.settings.provider}" answered something that is not JSON.`,
                { provider: this.settings.provider, detail: this.clean(text) });
        }
    }

    /** The AIError of an HTTP status (the provider text goes to detail, masked). */
    statusError(status: number, body: string, retryAfter: string | null): AIError {
        const provider = this.settings.provider;
        const refusal = refusalOf(status, body);
        if (refusal !== null) tellProviderRefusal(provider, refusal, status);
        const options = {
            provider, status,
            detail: this.clean(providerMessage(body)),
            retryable: RETRYABLE_STATUS.has(status),
            retryAfterMs: parseRetryAfter(retryAfter),
        };
        if (status === 401 || status === 403) {
            return new AIError("unauthorized", `The AI provider "${provider}" refused the credentials (HTTP ${status}): ` +
                `check AI.PROVIDERS.${provider.toUpperCase()}.API_KEY.`, options);
        }
        if (status === 429) {
            return new AIError("rate_limited", `The AI provider "${provider}" is limiting the requests (HTTP 429): try again later.`, options);
        }
        if (status === 408) {
            return new AIError("timeout", `The AI provider "${provider}" took too long (HTTP 408).`, options);
        }
        if (status >= 500 || status === 425) {
            return new AIError("server_error", `The AI provider "${provider}" failed (HTTP ${status}).`, options);
        }
        if (status === 404) {
            return new AIError("bad_request", `The AI provider "${provider}" answered 404: check the model name and the BASE_URL.`, options);
        }
        return new AIError("bad_request", `The AI provider "${provider}" refused the request (HTTP ${status}).`, options);
    }

    /** Any error of an attempt as an AIError (network errors and timeouts included). */
    private toAIError(error: unknown): AIError {
        if (error instanceof AIError) {
            return error;
        }
        const provider = this.settings.provider;
        const anyError = error as any;
        if (anyError?.name === "AbortError" || anyError?.name === "TimeoutError") {
            return new AIError("timeout", `The AI provider "${provider}" did not answer within ${this.settings.timeoutMs} ms (AI.TIMEOUT_MS).`, { provider });
        }
        const code = String(anyError?.cause?.code ?? anyError?.code ?? "");
        const hint = this.settings.unreachableHint ? ` ${this.settings.unreachableHint}` : "";
        return new AIError("unavailable", `The AI provider "${provider}" cannot be reached at ${this.origin()}${code ? ` (${code})` : ""}.${hint}`,
            { provider, retryable: RETRYABLE_NETWORK.has(code), detail: this.clean(String(anyError?.message ?? anyError)) });
    }

    /** Scheme, host and port of the provider (never a path or a query, they could carry keys). */
    private origin(): string {
        try {
            return new URL(this.settings.baseUrl).origin;
        } catch {
            return "the configured BASE_URL";
        }
    }

    /** A provider text without secrets, shortened. */
    private clean(text: string): string {
        let cleaned = String(text ?? "");
        for (const secret of this.settings.secrets ?? []) {
            if (secret && secret.length >= 4) {
                cleaned = cleaned.split(secret).join("***");
            }
        }
        return maskSecretsForLog(cleaned).slice(0, MAX_DETAIL_CHARS);
    }
}

/** The message inside the usual error bodies: { error: { message } }, { error: "..." }, { message }. */
export function providerMessage(body: string): string {
    try {
        const parsed = JSON.parse(body);
        const message = parsed?.error?.message ?? parsed?.error ?? parsed?.message ?? parsed?.detail;
        return typeof message === "string" ? message : JSON.stringify(message ?? parsed);
    } catch {
        return String(body ?? "");
    }
}

/** Retry-After in milliseconds: "5" (seconds) or an HTTP date. null when absent or invalid. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(value);
    return Number.isFinite(date) ? Math.max(0, date - now) : null;
}
