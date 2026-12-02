/*
    Sender and reply addresses, safe for the headers of an email.
*/

const ADDRESS = /^[^\s@<>",;\\]+@[^\s@<>",;\\]+\.[^\s@<>",;\\]+$/;

/** One plain address (no name, no list, no line breaks), or null. */
export function emailAddress(value?: string | null): string | null {
    const address = String(value ?? "").trim();
    return ADDRESS.test(address) ? address : null;
}

/**
 * The "From" header: `"Name" <address>`. The configured EMAIL_FROM may already be `Name <address>`;
 * a [fromName] replaces its name. The name is reduced to printable characters without quotes,
 * angle brackets or line breaks, so it can never inject another header.
 */
/**
 * The extra headers of an email without the ones that could inject another header or another message: the name must be a
 * plain header name and the value one line (a value with a line break is dropped). The headers of the message itself
 * (From, To, Subject, ...) are never replaced.
 */
export function safeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
    const reserved = /^(from|to|cc|bcc|subject|reply-to|content-type|content-transfer-encoding|mime-version|date|message-id)$/i;
    const safe: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers ?? {})) {
        if (/^[A-Za-z0-9-]{1,60}$/.test(name) && !reserved.test(name) && typeof value === "string" && !/[\r\n]/.test(value)) safe[name] = value;
    }
    return safe;
}

export function buildFromHeader(configuredFrom: string, fromName?: string | null): string {
    const raw = String(configuredFrom ?? "").trim();
    const match = raw.match(/<([^>]+)>/);
    const address = (match ? match[1] : raw).trim();
    const name = String(fromName ?? "").replace(/[\r\n\t"<>\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
    if (name === "" || address === "") return raw;
    return `"${name}" <${address}>`;
}
