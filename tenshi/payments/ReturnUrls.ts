import ConfigManager from "tenshi/config/ConfigManager";

/*
    Where the customer comes back from the page of a provider: PAYMENTS.RETURN_URL, or PAYMENTS.CANCEL_URL when they gave up. This is the only
    place that builds those addresses, and (2.1x) the one of a payment method saved at a page of the provider: PAYMENTS.METHODS_RETURN_URL
    (empty = /billing/payment-methods at the origin of RETURN_URL) with ?added=<id of the method>.

    Who pays from the custom domain of a company has no session in the main domain (2.1r.2), so the origin of both, and only the origin,
    becomes that domain. [domain] is never the text of a request: it is what OrganizationDomainService.returnDomainOf answered, null for any
    host that does not open the company now, so a payment can never send somebody to another site.
*/

export interface ReturnUrls {
    returnUrl: string;
    cancelUrl: string;
}

/** Both addresses, at [domain] (null: the one of the configuration) and with ?payment=[reference], so the front end knows which payment came back. */
export function returnUrlsOf(domain: string | null = null, reference: string | null = null): ReturnUrls {
    const { RETURN_URL, CANCEL_URL } = ConfigManager.getInstance().getConfig().PAYMENTS;
    return { returnUrl: addressOf(RETURN_URL, domain, reference), cancelUrl: addressOf(CANCEL_URL, domain, reference) };
}

/** An address that is empty or cannot be read stays as the configuration has it. */
function addressOf(configured: string, domain: string | null, reference: string | null): string {
    try {
        let url = new URL(configured);
        if (domain !== null) url = new URL(`https://${domain}${url.pathname}${url.search}${url.hash}`);
        if (reference !== null) url.searchParams.set("payment", reference);
        return url.toString();
    } catch {
        return configured ?? "";
    }
}

/** 2.1x. Where the person comes back after saving a payment method at a page of the provider, at [domain] (null: the one of the configuration). */
export function methodReturnUrlOf(domain: string | null, methodId: number): string {
    const { RETURN_URL, METHODS_RETURN_URL } = ConfigManager.getInstance().getConfig().PAYMENTS;
    let configured = String(METHODS_RETURN_URL ?? "").trim();
    if (configured === "") {
        try {
            configured = new URL("/billing/payment-methods", new URL(RETURN_URL).origin).toString();
        } catch {
            return "";
        }
    }
    try {
        let url = new URL(configured);
        if (domain !== null) url = new URL(`https://${domain}${url.pathname}${url.search}${url.hash}`);
        url.searchParams.set("added", String(methodId));
        return url.toString();
    } catch {
        return configured;
    }
}
