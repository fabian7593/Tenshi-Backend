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
export function buildFromHeader(configuredFrom: string, fromName?: string | null): string {
    const raw = String(configuredFrom ?? "").trim();
    const match = raw.match(/<([^>]+)>/);
    const address = (match ? match[1] : raw).trim();
    const name = String(fromName ?? "").replace(/[\r\n\t"<>\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
    if (name === "" || address === "") return raw;
    return `"${name}" <${address}>`;
}
