import { promises as dns } from "dns";
import { verifyRecordName } from "@TenshiJS/tenancy/CustomDomain";

/*
    The DNS check of a custom domain (2.1q, ADR 0032): reads the two records the customer had to create and says what it found, in the words
    of the product. A raw DNS error (ENOTFOUND, SERVFAIL...) never leaves this file.

      TXT    _tenshi-verify.<domain>   decides: the domain is proved when one of its values is the token of the company
      CNAME  <domain>                  informs only: a proxy (the orange cloud of Cloudflare) or an ALIAS hides it and the domain still works

    "missing" is an answer of the DNS (there is no such record). "unavailable" is no answer at all (a timeout, a broken server): it says
    nothing about the customer, so nobody loses a domain because of it.
*/

/** The two questions to the DNS. The tests give their own: they never ask a real server. */
export interface DomainResolver {
    /** The TXT records of [name]: each one is a list of chunks */
    resolveTxt(name: string): Promise<string[][]>;
    resolveCname(name: string): Promise<string[]>;
}

export type RecordResult = "ok" | "missing" | "different" | "unavailable";

/** What one record says: the value it must have and the ones it has now (a few, cut). */
export interface RecordCheck {
    result: RecordResult;
    name: string;
    expected: string;
    found: string[];
}

export interface DomainCheck {
    txt: RecordCheck;
    cname: RecordCheck;
}

/** What the answer shows of a value somebody else wrote in their DNS. */
const FOUND_MAX = 5;
const FOUND_LENGTH = 255;

/** The codes that mean "there is no such record" (Node uses the names of c-ares). */
const NO_RECORD: ReadonlySet<string> = new Set(["ENOTFOUND", "ENODATA"]);

let system: DomainResolver | null = null;
let forced: DomainResolver | null = null;

/** The resolver of the system, with a short wait: a person is looking at the screen. */
function systemResolver(): DomainResolver {
    if (system === null) {
        const resolver = new dns.Resolver({ timeout: 3000, tries: 2 });
        system = { resolveTxt: name => resolver.resolveTxt(name), resolveCname: name => resolver.resolveCname(name) };
    }
    return system;
}

/** The resolver in use. */
export function domainResolver(): DomainResolver {
    return forced ?? systemResolver();
}

/** Tests only: another resolver (null = the one of the system again). */
export function setDomainResolverForTests(resolver: DomainResolver | null): void {
    forced = resolver;
}

const clean = (name: string): string => name.trim().toLowerCase().replace(/\.$/, "");

async function check(name: string, expected: string, ask: () => Promise<string[]>, same: (value: string) => boolean): Promise<RecordCheck> {
    try {
        const values = await ask();
        const found = values.slice(0, FOUND_MAX).map(value => value.slice(0, FOUND_LENGTH));
        // Every value counts, not only the ones shown: a name may have TXT records of other services too
        const result: RecordResult = values.some(same) ? "ok" : values.length === 0 ? "missing" : "different";
        return { result, name, expected, found };
    } catch (error) {
        const code = String((error as { code?: unknown } | null)?.code ?? "");
        return { result: NO_RECORD.has(code) ? "missing" : "unavailable", name, expected, found: [] };
    }
}

/** Reads the records of [domain]: the TXT must have [token] (an empty one proves nothing), the CNAME should point to [target]. Never throws. */
export async function checkDomainRecords(domain: string, token: string, target: string, resolver: DomainResolver = domainResolver()): Promise<DomainCheck> {
    const proof = verifyRecordName(domain);
    const [txt, cname] = await Promise.all([
        check(proof, token, async () => (await resolver.resolveTxt(proof)).map(chunks => chunks.join("")), value => token !== "" && value.trim() === token),
        check(domain, target, () => resolver.resolveCname(domain), value => clean(value) === clean(target)),
    ]);
    return { txt, cname };
}
