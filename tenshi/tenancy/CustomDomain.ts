import { domainToASCII } from "url";

/*
    The custom domain of a company (TENANCY.CUSTOM_DOMAINS, 2.1q, ADR 0032): the name itself. Pure: no database, no network.

    It must be a subdomain (app.acme.com), never the root (acme.com): the customer points it with a CNAME, and a CNAME cannot live on the
    root of a domain (the same rule Shopify and GoHighLevel give). It can never be a name of the SaaS itself: nobody may take its address.
    Names with letters outside English are kept in Punycode, the form the DNS and the browsers use.

    The customer creates two DNS records:
      CNAME  app.acme.com                  -> TENANCY.CUSTOM_DOMAIN_TARGET   the visits arrive at the app
      TXT    _tenshi-verify.app.acme.com   =  <token>                        the proof that the company controls the domain
*/

/** The longest name of the DNS. The TXT record of the proof has to fit too. */
export const CUSTOM_DOMAIN_MAX = 253;

/** The label of the TXT record that proves the domain. */
export const VERIFY_LABEL = "_tenshi-verify";

/** The names that never belong to a company: the machine itself, private networks and the names kept for tests (RFC 6761). */
const SPECIAL_TLDS: ReadonlySet<string> = new Set(["localhost", "local", "internal", "lan", "home", "corp", "test", "example", "invalid", "onion", "alt", "arpa"]);

/**
 * The second part of the endings of two parts ("co.uk", "com.br", "co.cr"): with a country code after it, the name a company registers
 * has three parts (acme.co.uk), so its subdomains have four. A short list of the common ones, not the public suffix list: a root domain
 * that gets past it only fails later, when its CNAME cannot be created.
 */
const SECOND_LEVEL_ENDINGS: ReadonlySet<string> = new Set([
    "ac", "co", "com", "ed", "edu", "go", "gob", "gov", "gouv", "gub", "mil", "ne", "net", "nom", "or", "org", "sch",
]);

/** Why a name cannot be a custom domain: a stable code for the answer (data.errors, params.reason). */
export type CustomDomainProblem = "required" | "too_long" | "format" | "ip_address" | "reserved_name" | "root_domain" | "own_domain";

export type CustomDomainCheck = { ok: true; domain: string } | { ok: false; problem: CustomDomainProblem };

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The name in an address ("https://App.Acme.com:443/x" gives "app.acme.com"), or "" when there is none. */
export function hostnameOf(address: unknown): string {
    const text = String(address ?? "").trim();
    if (text === "") return "";
    const bare = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/[/?#].*$/, "").replace(/^[^@]*@/, "").replace(/:\d*$/, "").replace(/\.$/, "");
    return domainToASCII(bare);
}

/** How many parts the part of a name that is registered has: 2 ("acme.com"), or 3 with an ending of two parts ("acme.co.uk"). */
function registeredParts(labels: string[]): number {
    const [second, country] = labels.slice(-2);
    return labels.length >= 2 && /^[a-z]{2}$/.test(country) && SECOND_LEVEL_ENDINGS.has(second) ? 3 : 2;
}

/** The names of the SaaS, from its addresses (the front end, the API, the target of the CNAME): each registered domain, so its subdomains too. */
export function ownDomainsOf(addresses: ReadonlyArray<string | null | undefined>): string[] {
    const names = addresses.map(hostnameOf).filter(name => name.includes(".") && !/^[\d.]+$/.test(name) && !name.startsWith("["));
    return [...new Set(names.map(name => {
        const labels = name.split(".");
        return labels.slice(-registeredParts(labels)).join(".");
    }))];
}

/**
 * [value] as the domain is stored (lower case, Punycode, with no scheme, final dot or slash), or why it cannot be one. A person who pastes
 * "https://app.acme.com/" means "app.acme.com"; a path, a port or a user is a mistake. [own]: the names of the SaaS (ownDomainsOf).
 */
export function checkCustomDomain(value: unknown, own: ReadonlyArray<string> = []): CustomDomainCheck {
    const no = (problem: CustomDomainProblem): CustomDomainCheck => ({ ok: false, problem });
    if (typeof value !== "string" || value.trim() === "") return no("required");
    // Far longer than any name: refused before the conversion to Punycode works on it
    if (value.length > 1000) return no("too_long");
    const typed = value.trim().replace(/^https?:\/\//i, "").replace(/\/$/, "").replace(/\.$/, "");
    if (typed === "" || /[\s/?#@:\\%*[\]]/.test(typed)) return no(/^\[|:.*:/.test(typed) ? "ip_address" : "format");
    const name = domainToASCII(typed);
    if (name === "") return no(/^[\d.]+$/.test(typed) ? "ip_address" : "format");
    if (/^\d+(?:\.\d+){3}$/.test(name)) return no("ip_address");
    // The TXT record of the proof is longer than the domain, and it has to exist
    if (`${VERIFY_LABEL}.${name}`.length > CUSTOM_DOMAIN_MAX) return no("too_long");
    const labels = name.split(".");
    if (labels.some(label => !LABEL.test(label))) return no("format");
    const ending = labels[labels.length - 1];
    if (SPECIAL_TLDS.has(ending)) return no("reserved_name");
    if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(ending)) return no("format");
    if (own.some(domain => name === domain || name.endsWith(`.${domain}`))) return no("own_domain");
    if (labels.length <= registeredParts(labels)) return no("root_domain");
    return { ok: true, domain: name };
}

/** The name of the TXT record that proves [domain]. */
export function verifyRecordName(domain: string): string {
    return `${VERIFY_LABEL}.${domain}`;
}

/** A DNS record the customer creates where it manages its domain. */
export interface DomainRecord {
    type: "CNAME" | "TXT";
    name: string;
    value: string;
}

/** The two records of [domain]: where the visits go ([target]) and the proof ([token]). */
export function domainRecords(domain: string, token: string, target: string): DomainRecord[] {
    return [
        { type: "CNAME", name: domain, value: target },
        { type: "TXT", name: verifyRecordName(domain), value: token },
    ];
}

/** Whether [value] can be TENANCY.CUSTOM_DOMAIN_TARGET: a host name with a dot, with no scheme, port or path. */
export function isDomainTarget(value: unknown): boolean {
    if (typeof value !== "string" || value === "" || value.length > CUSTOM_DOMAIN_MAX || /^[\d.]+$/.test(value)) return false;
    const labels = value.split(".");
    return labels.length >= 2 && labels.every(label => LABEL.test(label));
}
