import { OAuthError } from "tenshi/oauth/OAuthErrors";
import { assertNotProbing } from "tenshi/openapi/RouteProbe";

/*
    The HTTP calls to the providers, with the native fetch of Node (no dependency) and a timeout.
    Errors never carry the body of the request (it has the client secret and the code), only the
    host and the status.
*/

/** fetch, or a double with the same shape (tests). */
export type OAuthFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The host of [url], for messages (never the path or the query: they can carry codes). */
function hostOf(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return "an invalid address";
    }
}

/** Calls [url] and answers its JSON. Throws OAuthError("provider_error") on any failure. */
export async function fetchJson(url: string, init: RequestInit, timeoutMs: number, fetchImpl: OAuthFetch = fetch): Promise<any> {
    assertNotProbing("The OAuth providers");
    let response: Response;
    try {
        response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
    } catch (error: any) {
        const reason = error?.name === "TimeoutError" ? `no answer in ${timeoutMs} ms` : "it cannot be reached";
        throw new OAuthError("provider_error", `The login provider at ${hostOf(url)} failed: ${reason} (OAUTH.TIMEOUT_MS)`);
    }
    const body = await response.text();
    let json: any = null;
    try {
        json = body === "" ? {} : JSON.parse(body);
    } catch {
        json = null;
    }
    if (!response.ok || json === null) {
        // OAuth error answers have "error" (a code, safe to log) and maybe "error_description"
        const code = json && typeof json.error === "string" ? ` (error=${json.error.slice(0, 60)})` : "";
        throw new OAuthError("provider_error", `The login provider at ${hostOf(url)} answered ${response.status}${code}`);
    }
    return json;
}

/** POST of a form (application/x-www-form-urlencoded), as the token endpoints of OAuth 2 expect. */
export async function postForm(url: string, fields: Record<string, string>, timeoutMs: number,
                               fetchImpl: OAuthFetch = fetch, headers: Record<string, string> = {}): Promise<any> {
    return fetchJson(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...headers },
        body: new URLSearchParams(fields).toString(),
    }, timeoutMs, fetchImpl);
}
