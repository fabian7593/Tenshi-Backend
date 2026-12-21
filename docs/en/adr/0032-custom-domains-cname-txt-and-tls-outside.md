# 0032. Custom domains: subdomain plus CNAME, TXT ownership, on-demand TLS outside the app

**Status:** accepted

## Context

The white label of a company ([ADR 0029](0029-company-branding-slug-and-contrast.md)) hid the brand of the SaaS but not its address: the sign-in of a company was `/o/{slug}` on the domain of the SaaS, and the links of its invitations too. An agency that resells the product needs the whole app at `app.agency.com`.

Three questions had to be answered: which names a company may use, how to know that a name is theirs (writing `app.google.com` in a form proves nothing), and who issues the HTTPS certificate of a name that nobody knew yesterday.

## Decision

- **Only a subdomain, with a CNAME** to one name of the SaaS (`TENANCY.CUSTOM_DOMAIN_TARGET`). The customer never writes an IP, so the SaaS can move its servers without asking anybody to change anything. The names of the SaaS itself, IP addresses and reserved names are refused.
- **A TXT record proves who owns it.** `_tenshi-verify.<domain>` with a token of the company. The CNAME only informs: a customer whose DNS uses a proxy hides it, and the domain is theirs anyway. The token belongs to the company and does not change.
- **Who controls the DNS wins.** A domain is unique. The one that proved it keeps it (`409 domain_taken`); a company that only wrote it does not block the owner, who gets its own record in the `409` and takes the domain by creating it. No support ticket, no domain held by a stranger.
- **The proof is checked every day.** Three days in a row without the record turn the domain off, because a domain that expired may belong to somebody else. A DNS that does not answer never counts. The record back turns it on by itself, and the people of the company are told both.
- **HTTPS is not of the app.** The proxy in front issues the certificates (Caddy on demand, Cloudflare for SaaS, Vercel) and asks `GET /public/tls/allowed` first. Tenshi keeps no private key and speaks with no certificate authority.
- **Nothing is erased.** A switch off or a lower plan (`custom_domain`) stops applying the domain and keeps it saved.
- **The public answers say nothing.** The same `404` for a domain that does not exist, waits, failed, or whose company is closed, paused or on another plan.
- **Who may enter at a host is answered by the backend, filtered** (`GET /me/organizations/by-domain`). A client workspace opens at the domain of its agency, and its people must never learn that there is an agency ([ADR 0030](0030-agency-access-is-resolved-not-copied.md)): giving the front end the id of the agency to compare would tell them.

This is the standard of the industry: Vercel, Shopify, Cloudflare for SaaS and HighLevel ask for a CNAME and a TXT or an equal proof.

## Alternatives considered

- **The main domain (`agency.com`) with an A record.** The DNS does not allow a CNAME there, so the customer would write the IP of the SaaS and every change of server would break every customer. Many also have a web page there.
- **Only the CNAME as the proof** (if it points here, it is theirs). Simpler, but it fails behind a proxy, and an old CNAME that the customer forgot lets another account take the name (a "subdomain takeover").
- **Verifying with a file or an email.** A file needs the domain to point here before it is proved; an email to `admin@agency.com` reaches nobody in most companies.
- **Issuing the certificates inside Tenshi (ACME).** Private keys in the database, the renewals, the limits of the authority and the ports 80 and 443 in the app: the work that Caddy already does well, with a much larger risk.
- **A wildcard certificate of the SaaS.** It covers `*.mysaas.com`, never the domain of a customer.

## Consequences

- New columns in `organizations` (`custom_domain` and five more; migration `OrganizationCustomDomain`, nothing that exists changes) and the job `tenshi:custom-domains`.
- The app needs a proxy that issues certificates on demand or an integration with one that has an API. [Deployment](../DEPLOYMENT.md#custom-domains-of-your-customers) has the file of Caddy.
- The session and the sign-in with an external provider stay in the main domain. A payment comes back to the domain where it was made when that domain opens the company of the request (`return_host`, 2.1r.2); anything else comes back to the main domain, so it is never an open redirect. The email address of the sender too: sending from the domain of the customer needs SPF and DKIM for each one, and is another decision.
- The list of endings of two parts (`co.uk`, `com.br`...) is short and kept by hand, without a dependency: a rare ending that is missing lets a main domain pass as a subdomain, and then its CNAME does not work. It harms nobody else.
