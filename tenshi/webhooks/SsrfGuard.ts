import dns from "dns";
import net from "net";
import { WebhooksConfig } from "tenshi/config/ConfigManager";

/*
    Protection against SSRF (server-side request forgery): a user registers a webhook URL and the
    SERVER calls it. Without care, "http://169.254.169.254/latest/meta-data" (the cloud metadata),
    "http://localhost:3306" or "http://10.0.0.5/admin" would make this server reach places the user
    cannot. So, with WEBHOOKS.BLOCK_PRIVATE_NETWORKS ("auto" = in production):

      - only http and https, without user:password in the URL (https only in production);
      - the host must resolve ONLY to public addresses: loopback, private, link-local, carrier-grade
        NAT, multicast, reserved and documentation ranges are refused (IPv4 and IPv6, also IPv4 hidden
        inside IPv6 like ::ffff:127.0.0.1);
      - the check runs when the endpoint is saved AND again at the moment of each connection: the
        address used to connect is the one that was checked (guardedLookup), so a DNS answer that
        changes between the check and the call (DNS rebinding) cannot sneak in. A host written as an
        address is not looked up: isRefusedLiteral checks it before connecting;
      - redirects are never followed (a public URL could redirect to a private one).

    WEBHOOKS.ALLOWED_HOSTS lists host names or IP addresses that are allowed anyway (an internal
    service you trust, or 127.0.0.1 in the tests).
*/

/** What the checks of an address read (the webhooks and, F2c, the external MCP servers share them). */
export type SsrfSettings = Pick<WebhooksConfig, "BLOCK_PRIVATE_NETWORKS" | "ALLOWED_HOSTS">;

/**
 * What is wrong with a URL, for the screen to say it in words: not an address, not http(s), http in production, a user or a password in
 * it, too long, a host that does not exist, or a private or local address.
 */
export type WebhookUrlProblem = "invalid" | "scheme" | "https_only" | "credentials" | "too_long" | "not_found" | "private";

/** Why a URL cannot receive webhooks. */
export class WebhookUrlError extends Error {
    constructor(message: string, public readonly problem: WebhookUrlProblem = "invalid") {
        super(message);
        this.name = "WebhookUrlError";
    }
}

/** The ranges that are never "the internet". */
const BLOCKED = new net.BlockList();
for (const [network, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
    ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
    ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as Array<[string, number]>) {
    BLOCKED.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
    ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as Array<[string, number]>) {
    BLOCKED.addSubnet(network, prefix, "ipv6");
}

/** The IPv4 address hidden in an IPv4-mapped IPv6 address (::ffff:10.0.0.1 or ::ffff:a00:1), or null. */
function embeddedIpv4(address: string): string | null {
    const lower = address.toLowerCase();
    const dotted = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (dotted) return dotted[1];
    const hex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hex) {
        const high = parseInt(hex[1], 16);
        const low = parseInt(hex[2], 16);
        return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
    }
    return null;
}

/** Whether [address] (an IP) belongs to a private, local or reserved range. Not an IP = blocked. */
export function isBlockedAddress(address: string): boolean {
    const clean = String(address ?? "").replace(/^\[|\]$/g, "");
    const version = net.isIP(clean);
    if (version === 4) return BLOCKED.check(clean, "ipv4");
    if (version === 6) {
        const mapped = embeddedIpv4(clean);
        return mapped !== null ? BLOCKED.check(mapped, "ipv4") : BLOCKED.check(clean, "ipv6");
    }
    return true;
}

/** Whether private addresses are refused with these settings ("auto" = only in production). */
export function blocksPrivateNetworks(settings: Pick<WebhooksConfig, "BLOCK_PRIVATE_NETWORKS">, env: NodeJS.ProcessEnv = process.env): boolean {
    return settings.BLOCK_PRIVATE_NETWORKS === "auto" ? env.NODE_ENV === "production" : settings.BLOCK_PRIVATE_NETWORKS === true;
}

/** Whether [hostOrAddress] is in WEBHOOKS.ALLOWED_HOSTS. */
export function isAllowedHost(hostOrAddress: string, settings: Pick<WebhooksConfig, "ALLOWED_HOSTS">): boolean {
    const value = String(hostOrAddress ?? "").toLowerCase().replace(/^\[|\]$/g, "");
    return (settings.ALLOWED_HOSTS ?? []).some(allowed => allowed.toLowerCase().replace(/^\[|\]$/g, "") === value);
}

/** Checks the form of a webhook URL (before any DNS). Returns it parsed; throws WebhookUrlError. */
export function parseWebhookUrl(url: unknown, settings: WebhooksConfig, env: NodeJS.ProcessEnv = process.env): URL {
    let parsed: URL;
    try {
        parsed = new URL(String(url ?? ""));
    } catch {
        throw new WebhookUrlError("The webhook URL is not a valid absolute URL (https://example.com/hooks)");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new WebhookUrlError("The webhook URL must use http or https", "scheme");
    }
    if (env.NODE_ENV === "production" && parsed.protocol !== "https:" && !isAllowedHost(parsed.hostname, settings)) {
        throw new WebhookUrlError("In production the webhook URL must use https", "https_only");
    }
    if (parsed.username !== "" || parsed.password !== "") {
        throw new WebhookUrlError("The webhook URL must not carry a user or a password: the signature proves who sends it", "credentials");
    }
    if (String(url).length > 2000) {
        throw new WebhookUrlError("The webhook URL is longer than 2000 characters", "too_long");
    }
    return parsed;
}

/**
 * Whether [hostname] is written as an address (http://10.0.0.5) that is refused. Node connects to it without asking the lookup, so
 * guardedLookup never sees it: who connects asks here first.
 */
export function isRefusedLiteral(hostname: string, settings: SsrfSettings, env: NodeJS.ProcessEnv = process.env): boolean {
    const address = String(hostname ?? "").replace(/^\[|\]$/g, "");
    return net.isIP(address) !== 0 && blocksPrivateNetworks(settings, env) && !isAllowedHost(address, settings) && isBlockedAddress(address);
}

export type LookupAddress = { address: string; family: number };
export type DnsLookup = (hostname: string, options: { all: true }) => Promise<LookupAddress[]>;

const defaultLookup: DnsLookup = (hostname, options) => dns.promises.lookup(hostname, options);

/** The addresses of [hostname] that are refused (empty = it can be called). */
export async function refusedAddresses(hostname: string, settings: SsrfSettings, lookup: DnsLookup = defaultLookup,
                                       env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
    if (!blocksPrivateNetworks(settings, env) || isAllowedHost(hostname, settings)) return [];
    const addresses = await lookup(hostname.replace(/^\[|\]$/g, ""), { all: true });
    if (addresses.length === 0) return [hostname];
    return addresses.map(entry => entry.address).filter(address => isBlockedAddress(address) && !isAllowedHost(address, settings));
}

/**
 * Throws WebhookUrlError when [url] cannot receive webhooks: its form (parseWebhookUrl), a host that
 * does not resolve, or one that resolves to a refused address.
 */
export async function assertDeliverableUrl(url: unknown, settings: WebhooksConfig, lookup: DnsLookup = defaultLookup,
                                           env: NodeJS.ProcessEnv = process.env): Promise<URL> {
    const parsed = parseWebhookUrl(url, settings, env);
    let refused: string[];
    try {
        refused = await refusedAddresses(parsed.hostname, settings, lookup, env);
    } catch {
        throw new WebhookUrlError(`The host of the webhook URL (${parsed.hostname}) cannot be resolved`, "not_found");
    }
    if (refused.length > 0) {
        throw new WebhookUrlError(`The webhook URL points to a private or local address (${parsed.hostname}): ` +
            "use a public address, or add the host to WEBHOOKS.ALLOWED_HOSTS if you trust it", "private");
    }
    return parsed;
}

/**
 * A lookup for http.request: it resolves the host and checks the addresses at the moment of the
 * connection, and connects only to an address that passed the check (no DNS rebinding).
 */
export function guardedLookup(settings: SsrfSettings, env: NodeJS.ProcessEnv = process.env): net.LookupFunction {
    return ((hostname: string, options: any, callback: (...args: any[]) => void) => {
        const done = typeof options === "function" ? options : callback;
        const wantsAll = typeof options === "object" && options !== null && options.all === true;
        dns.lookup(hostname, { all: true }, (error, addresses) => {
            if (error) return done(error);
            let usable = addresses;
            if (blocksPrivateNetworks(settings, env) && !isAllowedHost(hostname, settings)) {
                usable = addresses.filter(entry => !isBlockedAddress(entry.address) || isAllowedHost(entry.address, settings));
                if (usable.length !== addresses.length || usable.length === 0) {
                    return done(new WebhookUrlError(`Blocked: ${hostname} resolves to a private or local address (SSRF protection)`));
                }
            }
            if (wantsAll) return done(null, usable);
            return done(null, usable[0].address, usable[0].family);
        });
    }) as net.LookupFunction;
}
