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

/** A website that opened the line of the chat, and when it did it last (customer_chat_settings.seen). */
export interface ChatSighting {
    origin: string;
    date: string;
}

/** The websites that are not in the list of the company and still opened its line: only the last ones are kept (anybody can copy the line). */
const MAX_REFUSED_SIGHTINGS = 3;
/** After these days without being opened, a website is forgotten. */
const SIGHTING_DAYS = 30;
/** The same website is written once a minute at most: a visit is not worth a write. */
const SIGHTING_AGAIN_MS = 60_000;

/** The website of [value] as it is remembered: like normalizeOrigin, but http too (the screen says that the chat needs https). */
export function sightingOriginOf(value: unknown): string | null {
    if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return null;
    const plain = /^http:/i.test(value.trim());
    const secure = normalizeOrigin(value.trim().replace(/^http:/i, "https:"));
    return secure !== null && plain ? secure.replace(/^https:/, "http:") : secure;
}

/** The sightings of [seen] that still count, the last first. */
export function recentSightings(seen: ChatSighting[], now: Date = new Date()): ChatSighting[] {
    const oldest = now.getTime() - SIGHTING_DAYS * 24 * 60 * 60 * 1000;
    return seen.filter(one => Date.parse(one.date) >= oldest).sort((a, b) => Date.parse(b.date) - Date.parse(a.date));
}

/** [seen] with [origin] opened [now], or null when there is nothing new to write. [origins]: the list of the company. */
export function withSighting(seen: ChatSighting[], origin: string, origins: string[], now: Date = new Date()): ChatSighting[] | null {
    const known = seen.find(one => one.origin === origin);
    if (known !== undefined && now.getTime() - Date.parse(known.date) < SIGHTING_AGAIN_MS) return null;
    const next = recentSightings([{ origin, date: now.toISOString() }, ...seen.filter(one => one.origin !== origin)], now);
    const refused = next.filter(one => !origins.includes(one.origin)).slice(0, MAX_REFUSED_SIGHTINGS);
    return next.filter(one => origins.includes(one.origin) || refused.includes(one));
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
