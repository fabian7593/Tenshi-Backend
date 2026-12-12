import ConfigManager from "tenshi/config/ConfigManager";
import { EventBus, eventBus } from "tenshi/events/EventBus";
import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";

/*
    2.1x. Apple Pay and Google Pay through Stripe only show on a domain registered at Stripe (POST /v1/payment_method_domains), served over HTTPS.

        registerWalletDomain(host)          registers one domain (npm run tenshi -- payments stripe-domain <host>)
        registerWalletDomainSubscriber()    a custom domain of a company that is verified and applied (organization.domain_verified) is
                                            registered by itself, in the background, while Stripe is on and PAYMENTS.PROVIDERS.STRIPE.WALLETS
                                            is true; a failure is only logged (the command does it by hand)
*/

/** What Stripe answered: the id of the domain and the state of each wallet there ("active", "inactive"...). */
export interface WalletDomainResult {
    domain: string;
    id: string | null;
    applePay: string | null;
    googlePay: string | null;
}

const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

/** [host] as a domain name ("app.example.com"), or null: never a scheme, a port, a path or an IP. */
export function walletDomainOf(host: unknown): string | null {
    if (typeof host !== "string") return null;
    const domain = host.trim().toLowerCase().replace(/\.$/, "");
    return HOST.test(domain) && !/^\d+(\.\d+){3}$/.test(domain) ? domain : null;
}

/** Whether the wallets of Stripe are on: Stripe on and PAYMENTS.PROVIDERS.STRIPE.WALLETS not false. */
export function stripeWalletsOn(): boolean {
    const stripe = ConfigManager.getInstance().getConfig().PAYMENTS?.PROVIDERS?.STRIPE;
    return stripe?.ENABLED === true && stripe.WALLETS !== false;
}

/** Registers [host] at Stripe for Apple Pay and Google Pay. Throws PaymentError when the host is not a domain or Stripe cannot be used. */
export async function registerWalletDomain(host: unknown): Promise<WalletDomainResult> {
    const domain = walletDomainOf(host);
    if (domain === null) throw new PaymentError("invalid_request", "Write the domain only, such as app.example.com (no https://, no port, no path)");
    const provider = PaymentProviderFactory.forName("stripe") as unknown as { registerDomain?: (domain: string) => Promise<Omit<WalletDomainResult, "domain">> };
    if (typeof provider.registerDomain !== "function") throw new PaymentError("invalid_request", "The Stripe adapter in use cannot register domains");
    return { domain, ...(await provider.registerDomain(domain)) };
}

/** A custom domain that a company verified (and that opens the app) is registered at Stripe by itself, in the background. */
export function registerWalletDomainSubscriber(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("organization.domain_verified", async (event) => {
        if (!event.applied || !stripeWalletsOn()) return;
        try {
            await registerWalletDomain(event.domain);
        } catch (error) {
            await insertLogBackend("registerWalletDomain", "WalletDomains",
                `Stripe did not register the domain of organization ${event.organizationId} for Apple Pay and Google Pay: ${error instanceof Error ? error.message : String(error)}. ` +
                "Run npm run tenshi -- payments stripe-domain <host>", 502, "ERROR", null, null).catch(() => undefined);
        }
    }, { mode: "async", name: "payments:wallet-domain" });
}
