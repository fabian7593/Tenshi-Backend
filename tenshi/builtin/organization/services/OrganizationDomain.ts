import { randomBytes } from "crypto";
import { config } from "@TenshiJS/index";
import { Organization } from "@TenshiJS/entity/Organization";
import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { systemContext } from "@TenshiJS/events/EventContext";
import { fieldError } from "@TenshiJS/errors/FieldErrors";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { DomainRecord, domainRecords, hostnameOf, ownDomainsOf } from "@TenshiJS/tenancy/CustomDomain";
import { MyMembership } from "@TenshiJS/tenancy/Memberships";
import { OrganizationRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";
import {
    AppliedBranding, BrandingAccess, BrandingPlanError, BrandingView, CustomDomainView, OrganizationBrandingService, brandingAccessOf, customDomainView, customDomainsOn,
    brandAgencyIdOf, domainApplies, upgradeAvailableFor,
} from "@TenshiJS/builtin/organization/services/OrganizationBranding";
import { DomainCheck, checkDomainRecords } from "@TenshiJS/builtin/organization/services/DomainDns";

/*
    The custom domain of a company (2.1q, ADR 0032; TENANCY.CUSTOM_DOMAINS, part of the white label): the whole app opens at app.acme.com with
    the brand of the company.

      pending    saved, waiting for its TXT record: it opens nothing
      verified   proved: it works while the switch, the plan and the company allow it
      failed     it was proved and its TXT record has been missing for FAILED_DAYS days in a row: it stopped working. The daily check goes on,
                 so it works again by itself when the record is back

    Who has the right to a domain is who controls its DNS. Two companies never have the same one: the first that proves it keeps it. A
    company that only wrote a domain (pending) or lost its record (failed) does not block the real owner: the answer 409 domain_taken gives
    that owner its own TXT record, and once the DNS has it the domain is theirs (Vercel moves a domain between accounts the same way).

    HTTPS is not issued here: the proxy in front of the app (Caddy, Cloudflare, Vercel) does it and asks tlsAllowed() first.
*/

/** Days in a row without the TXT record before a domain stops working. */
export const FAILED_DAYS = 3;

/** A domain is checked once a day: the job runs every 24 hours, and a check made by hand today is not repeated. */
const CHECK_EVERY_MS = 20 * 3_600_000;

/** How many domains one page of the daily check reads, and how many it asks the DNS for at the same time. */
const PAGE = 100;
const AT_ONCE = 5;

/** Another company has the domain. [records]: how to prove it is yours; null when the other company has proved it already. */
export class DomainTakenError extends OrganizationRuleError {
    constructor(public readonly records: DomainRecord[] | null) {
        super("domain_taken", records === null ? "Another company uses that domain"
            : "Another company wrote that domain but has not proved it. If it is yours, create the TXT record of data.records and send it again");
        this.withFields(fieldError("domain", "duplicate"));
    }
}

/** What POST /organization/branding/domain/verify answers. */
export interface DomainVerification {
    verified: boolean;
    custom_domain: CustomDomainView;
    check: DomainCheck;
}

const notFound = () => new OrganizationRuleError("not_found", "The organization does not exist");
const taken = () => new DomainTakenError(null);

/** Whether the company [id] opens at the domain of [company]: it is that company, or a client workspace its brand covers now ([link]: see brandAgencyIdOf). */
function opensAt(company: Organization, id: string, link: Pick<Organization, "parent_id" | "transferred_at">): boolean {
    const owner = String(company.id);
    return id === owner || brandAgencyIdOf(link) === owner;
}

/** The names of the SaaS itself: no company may use them nor a subdomain of them. */
export function ownDomains(): string[] {
    return ownDomainsOf([config.COMPANY.FRONT_END_HOST, config.COMPANY.BACKEND_HOST, config.TENANCY.CUSTOM_DOMAIN_TARGET]);
}

export class OrganizationDomainService {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly branding: OrganizationBrandingService = new OrganizationBrandingService()) {}

    /** The switches are on (404 otherwise) and, with [plan], the plan of the company includes the custom domain (402 otherwise). */
    private async requireDomains(organizationId: string, plan: boolean = true): Promise<BrandingAccess> {
        const access = plan ? await this.branding.requireLevel(organizationId, "white_label") : await brandingAccessOf(organizationId);
        if (access.mode === "off") throw new OrganizationRuleError("branding_off", "Company branding is turned off (TENANCY.ORG_BRANDING)");
        if (!customDomainsOn()) throw new OrganizationRuleError("custom_domains_off", "Custom domains are turned off (TENANCY.CUSTOM_DOMAINS)");
        if (plan && !access.features.custom_domain) {
            throw new BrandingPlanError("custom_domain", access.plan, await upgradeAvailableFor("custom_domain", access.plan));
        }
        return access;
    }

    /** The row of [organizationId] locked, while it is not closed. */
    private async lockLive(organizationId: string): Promise<Organization> {
        const row = await this.organizations.lockOrganization(organizationId);
        if (row === null) throw notFound();
        if (row.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        return row;
    }

    /**
     * PUT /organization/branding/domain: saves [domain] (checked already, see checkCustomDomain) as pending and answers the branding with the two
     * DNS records to create. The same domain again changes nothing. One that another company holds without having proved it goes to this
     * one, verified, when the DNS already has the token of this one; else 409 domain_taken with the record that proves it.
     */
    async save(organizationId: string, domain: string, context: EventContext): Promise<BrandingView> {
        await this.requireDomains(organizationId);
        const current = await this.branding.liveRow(organizationId);
        if (current.custom_domain === domain) return this.branding.read(organizationId);

        const token = await this.organizations.domainTokenOf(organizationId, randomBytes(16).toString("hex"));
        const holder = await this.organizations.findByCustomDomain(domain);
        const free = holder === null || holder.status === "closed" || Boolean(Number(holder.is_deleted));
        if (!free) {
            if (holder.custom_domain_status === "verified") throw taken();
            // Outside the transaction: the DNS may take seconds and no row waits for it
            const check = await checkDomainRecords(domain, token, config.TENANCY.CUSTOM_DOMAIN_TARGET);
            if (check.txt.result !== "ok") {
                throw new DomainTakenError(domainRecords(domain, token, config.TENANCY.CUSTOM_DOMAIN_TARGET).filter(record => record.type === "TXT"));
            }
        }
        const now = new Date();
        await withTransaction(async () => {
            const row = await this.lockLive(organizationId);
            if (holder !== null) await this.releaseFrom(holder.id, domain, free);
            await this.write(organizationId, {
                custom_domain: domain, custom_domain_status: free ? "pending" : "verified", custom_domain_failures: 0,
                custom_domain_verified_at: free ? null : now, custom_domain_checked_at: free ? null : now,
            });
            await eventBus.publish("organization.updated", {
                organizationId, changes: { "branding.custom_domain": { from: row.custom_domain ?? null, to: domain } }, context,
            });
            if (!free) await eventBus.publish("organization.domain_verified", { organizationId, domain, recovered: false, applied: true, context });
        });
        return this.branding.read(organizationId);
    }

    /**
     * Takes [domain] from the company [holderId], read again and locked: it may have proved it (or left it) since it was read. Its audit says
     * the system did it, never who of the other company asked for the domain.
     */
    private async releaseFrom(holderId: string, domain: string, wasFree: boolean): Promise<void> {
        const holder = await this.organizations.lockDomainHolder(holderId);
        if (holder === null || holder.custom_domain !== domain) return;
        const gone = holder.status === "closed" || Boolean(Number(holder.is_deleted));
        if (!gone && (wasFree || holder.custom_domain_status === "verified")) throw taken();
        await this.organizations.saveBranding(holderId, CLEARED);
        await eventBus.publish("organization.updated", {
            organizationId: holderId, changes: { "branding.custom_domain": { from: domain, to: null } }, via: "domain_proved_by_another", context: systemContext(),
        });
    }

    /** Writes the columns of the domain; a domain another company saved in the same moment (the unique index) is a domain_taken. */
    private async write(organizationId: string, fields: Parameters<OrganizationRepository["saveBranding"]>[1]): Promise<void> {
        try {
            await this.organizations.saveBranding(organizationId, fields);
        } catch (error) {
            if ((error as { code?: string } | null)?.code === "ER_DUP_ENTRY") throw taken();
            throw error;
        }
    }

    /**
     * POST /organization/branding/domain/verify: asks the DNS now. The TXT record decides; the CNAME only informs. A domain that works does not
     * stop because of a check made by hand: only the daily one counts the days.
     */
    async verify(organizationId: string, context: EventContext, now: Date = new Date()): Promise<DomainVerification> {
        const access = await this.requireDomains(organizationId);
        const asked = await this.branding.liveRow(organizationId);
        if (!asked.custom_domain) throw new OrganizationRuleError("domain_not_set", "The company has no custom domain: save one first (PUT /organization/branding/domain)");
        const domain = asked.custom_domain;
        const check = await checkDomainRecords(domain, asked.custom_domain_token ?? "", config.TENANCY.CUSTOM_DOMAIN_TARGET);
        const proved = check.txt.result === "ok";
        if (check.txt.result !== "unavailable") {
            await withTransaction(async () => {
                const row = await this.lockLive(organizationId);
                // Another person changed the domain while the DNS answered: this check is about the old one
                if (row.custom_domain !== domain) return;
                if (proved) await this.markVerified(row, access, context, now);
                else if (row.custom_domain_status !== "verified") await this.organizations.saveBranding(organizationId, { custom_domain_checked_at: now });
            });
        }
        const custom = customDomainView(await this.branding.liveRow(organizationId), access);
        return { verified: proved && custom.domain === domain && custom.status === "verified", custom_domain: custom, check };
    }

    private async markVerified(row: Organization, access: BrandingAccess, context: EventContext, now: Date): Promise<void> {
        const changed = row.custom_domain_status !== "verified";
        await this.organizations.saveBranding(row.id, {
            custom_domain_status: "verified", custom_domain_failures: 0, custom_domain_checked_at: now, ...(changed ? { custom_domain_verified_at: now } : {}),
        });
        if (!changed) return;
        const applied = domainApplies(Object.assign(new Organization(), row, { custom_domain_status: "verified" }), access);
        await eventBus.publish("organization.domain_verified", {
            organizationId: row.id, domain: String(row.custom_domain), recovered: row.custom_domain_status === "failed", applied, context,
        });
    }

    /** DELETE /organization/branding/domain: the company has no custom domain; its sign-in is /o/{slug} again. It needs no plan: leaving is always possible. */
    async remove(organizationId: string, context: EventContext): Promise<BrandingView> {
        await this.requireDomains(organizationId, false);
        await withTransaction(async () => {
            const row = await this.lockLive(organizationId);
            if (!row.custom_domain) return;
            await this.organizations.saveBranding(organizationId, CLEARED);
            await eventBus.publish("organization.updated", { organizationId, changes: { "branding.custom_domain": { from: row.custom_domain, to: null } }, context });
        });
        return this.branding.read(organizationId);
    }

    /** The company whose custom domain [host] is, only when it applies now. null for everything else: nothing says which case it is. */
    private async companyAt(host: string): Promise<Organization | null> {
        if (!customDomainsOn()) return null;
        const domain = hostnameOf(host);
        if (domain === "" || domain.length > 253) return null;
        const row = await this.organizations.findByCustomDomain(domain);
        if (row === null || Boolean(Number(row.is_deleted)) || row.custom_domain_status !== "verified" || row.status !== "active") return null;
        return domainApplies(row, await brandingAccessOf(row.id)) ? row : null;
    }

    /**
     * GET /public/branding/by-domain?host=: what a stranger may see of the company of that domain, its slug and its id (2.1r.2: for the server
     * of the front end; the read by slug never says it).
     */
    async publicByDomain(host: string): Promise<(AppliedBranding & { slug: string | null; organization_id: string }) | null> {
        const row = await this.companyAt(host);
        if (row === null) return null;
        const applied = await this.branding.publicOf(row);
        return applied === null ? null : { ...applied, slug: row.slug ?? null, organization_id: String(row.id) };
    }

    /**
     * GET /me/organizations/by-domain?host= (2.1r.2): which of the [memberships] of a person open at [host]: the company of the domain and the
     * client workspaces its brand covers now. null: the host opens no company. The answer never says which of the two each one is.
     */
    async membershipsAt(host: string, memberships: MyMembership[]): Promise<MyMembership[] | null> {
        const company = await this.companyAt(host);
        return company === null ? null : memberships.filter(item => opensAt(company, item.id, item.agencyLink));
    }

    /**
     * 2.1r.2: the custom domain where who pays for [organizationId] comes back from the page of the provider: the one of [host] (return_host of
     * a body, whatever it is) while that company opens there now, the same rule as membershipsAt. null: the main domain, also for a host
     * nobody knows, the domain of another company or with the switch off. It answers the domain the company saved, never the text received, so
     * a payment can never send somebody to another site.
     */
    async returnDomainOf(host: unknown, organizationId: string | null): Promise<string | null> {
        if (typeof host !== "string" || organizationId === null) return null;
        const company = await this.companyAt(host);
        if (company === null) return null;
        const paying = String(company.id) === organizationId ? company : await this.organizations.findBranding(organizationId);
        return paying !== null && opensAt(company, organizationId, paying) ? company.custom_domain ?? null : null;
    }

    /** GET /public/tls/allowed?domain=: whether the proxy may ask for an HTTPS certificate for [domain]. */
    async tlsAllowed(domain: string): Promise<boolean> {
        return (await this.companyAt(domain)) !== null;
    }

    /**
     * The custom domain the links of [organizationId] use (its invitations), or null: the main domain. A client workspace without one of its own
     * uses the one of its agency, like the rest of the brand.
     */
    async linkDomainOf(organizationId: string): Promise<string | null> {
        if (!customDomainsOn()) return null;
        const row = await this.organizations.findBranding(organizationId);
        if (row === null) return null;
        if (row.custom_domain && domainApplies(row, await brandingAccessOf(row.id))) return row.custom_domain;
        const agency = await this.branding.providerOf(row);
        return agency !== null && agency.custom_domain && domainApplies(agency, await brandingAccessOf(agency.id)) ? agency.custom_domain : null;
    }

    /**
     * The daily check (job tenshi:custom-domains): every domain that was proved once. FAILED_DAYS days in a row without the TXT record turn it
     * off (failed) and a record that is back turns it on again; the owners are told both (organization.domain_failed and
     * organization.domain_verified). A DNS that does not answer counts for nothing. A company whose plan or switch does not apply the domain is
     * checked too, with no notice: it would say that something stopped working that was not working.
     */
    async checkDue(now: Date = new Date()): Promise<{ checked: number; failed: number; recovered: number }> {
        const total = { checked: 0, failed: 0, recovered: 0 };
        if (!customDomainsOn()) return total;
        const before = new Date(now.getTime() - CHECK_EVERY_MS);
        let after = "";
        for (;;) {
            const rows = await this.organizations.dueDomainChecks(before, after, PAGE);
            for (let start = 0; start < rows.length; start += AT_ONCE) {
                const results = await Promise.all(rows.slice(start, start + AT_ONCE).map(row => this.checkOne(row, now).catch(error => {
                    // It stays due: the check of tomorrow tries again; the log has the reason
                    console.error(`Checking the custom domain of the organization ${row.id} failed: ${error instanceof Error ? error.message : String(error)}`);
                    return null;
                })));
                for (const result of results) {
                    if (result === null) continue;
                    total.checked++;
                    if (result !== "same") total[result]++;
                }
            }
            if (rows.length < PAGE) return total;
            after = rows[rows.length - 1].id;
        }
    }

    private async checkOne(read: Organization, now: Date): Promise<"same" | "failed" | "recovered" | null> {
        const domain = String(read.custom_domain);
        const { txt } = await checkDomainRecords(domain, read.custom_domain_token ?? "", config.TENANCY.CUSTOM_DOMAIN_TARGET);
        if (txt.result === "unavailable") return null;
        const access = await brandingAccessOf(read.id);
        return withTransaction(async () => {
            const row = await this.organizations.lockOrganization(read.id);
            // Changed, removed or verified by hand while the DNS answered: this check is about something else
            if (row === null || row.custom_domain !== domain || row.custom_domain_status !== read.custom_domain_status) return null;
            if (txt.result === "ok") {
                await this.markVerified(row, access, systemContext(), now);
                return row.custom_domain_status === "failed" ? "recovered" : "same";
            }
            if (row.custom_domain_status === "failed") {
                await this.organizations.saveBranding(row.id, { custom_domain_checked_at: now });
                return "same";
            }
            const failures = Number(row.custom_domain_failures ?? 0) + 1;
            const failed = failures >= FAILED_DAYS;
            await this.organizations.saveBranding(row.id, { custom_domain_checked_at: now, custom_domain_failures: failures, ...(failed ? { custom_domain_status: "failed" } : {}) });
            if (!failed) return "same";
            await eventBus.publish("organization.domain_failed", {
                organizationId: row.id, domain, days: failures, applied: domainApplies(row, access), context: systemContext(),
            });
            return "failed";
        });
    }
}

/** The columns of a company without a custom domain. Its token stays: the same DNS record works if it comes back. */
const CLEARED = Object.freeze({
    custom_domain: null, custom_domain_status: null, custom_domain_verified_at: null, custom_domain_checked_at: null, custom_domain_failures: 0,
});

let shared: OrganizationDomainService | null = null;

/** The shared instance, made on its first use (made at import time it would open the database, see OrganizationClosingService.ts). */
export function organizationDomainService(): OrganizationDomainService {
    shared ??= new OrganizationDomainService();
    return shared;
}
