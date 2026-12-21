import { createHash, randomBytes } from "crypto";

/*
    Where the chat for the customers of a company may open, and the keys of the door. Pure functions: the tests read them alone.

        normalizeOrigin("https://Www.Example.com/contact")  -> "https://www.example.com"
        originAllowed({ origins, hosted_page }, origin)     -> whether a message from there is served

    An origin is what a browser sends in the Origin header: scheme, host and port, never a path. https only, but http for the
    computer itself (localhost, 127.0.0.1), so a company can try the widget before it goes live.
*/

/** The origin of the page of its own of each company (on the domain of the application), for a company without a website. */
export const HOSTED_ORIGIN = "hosted";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** [value] as an origin ("https://www.example.com"), or null when it is not one a company may list. */
export function normalizeOrigin(value: unknown): string | null {
    if (typeof value !== "string") return null;
    let text = value.trim();
    if (text === "" || text.length > 200) return null;
    // A company writes "www.example.com": it means https
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return null;
    }
    if (url.username !== "" || url.password !== "") return null;
    const local = LOCAL_HOSTS.has(url.hostname.toLowerCase());
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    const host = url.hostname.toLowerCase();
    // A real name has a dot (example.com), the computer itself is the only exception; no wildcards
    if (!local && (!host.includes(".") || host.includes("*") || host.startsWith(".") || host.endsWith("."))) return null;
    return `${url.protocol}//${url.host.toLowerCase()}`;
}

/** The origins of [values], each once and in order; the first that is not valid is [invalid]. */
export function normalizeOrigins(values: unknown[]): { origins: string[]; invalid: string | null } {
    const origins: string[] = [];
    for (const value of values) {
        const origin = normalizeOrigin(value);
        if (origin === null) return { origins, invalid: String(value ?? "").slice(0, 200) };
        if (!origins.includes(origin)) origins.push(origin);
    }
    return { origins, invalid: null };
}

/** Whether a message that comes from [origin] may be served by the chat of [settings]. No origin: never. */
export function originAllowed(settings: { origins: string[]; hosted_page: boolean }, origin: string | null): boolean {
    if (origin === null) return false;
    if (origin === HOSTED_ORIGIN) return settings.hosted_page;
    const normalized = normalizeOrigin(origin);
    return normalized !== null && settings.origins.includes(normalized);
}

/** A new public key of a company: random, written in the line pasted on its website ("cc_" and 32 characters). */
export function newPublicKey(): string {
    return `cc_${randomBytes(24).toString("base64url")}`;
}

/** Whether [value] looks like a public key (it is looked up only then). */
export function isPublicKey(value: unknown): value is string {
    return typeof value === "string" && /^cc_[A-Za-z0-9_-]{20,40}$/.test(value);
}

/** A new token for the browser of a visitor (it keeps it; only its hash is stored). */
export function newVisitorToken(): string {
    return randomBytes(32).toString("base64url");
}

/** Whether [value] looks like a token of a visitor. */
export function isVisitorToken(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{40,64}$/.test(value);
}

/** The hash of the token of a visitor, the only thing of it the database keeps. */
export function visitorHashOf(token: string): string {
    return createHash("sha256").update(token, "utf8").digest("hex");
}
