import ConfigManager from "tenshi/config/ConfigManager";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { PaymentFetch } from "tenshi/payments/PaymentHttp";
import { resolvePaymentProvider, ResolvedPaymentProvider } from "tenshi/payments/PaymentConfig";
import { IPaymentProvider } from "tenshi/payments/providers/IPaymentProvider";
import { FakeProvider } from "tenshi/payments/providers/FakeProvider";
import { StripeProvider } from "tenshi/payments/providers/StripeProvider";
import { PayPalProvider } from "tenshi/payments/providers/PayPalProvider";
import { TilopayProvider } from "tenshi/payments/providers/TilopayProvider";
import { ManualProvider } from "tenshi/payments/providers/ManualProvider";

/*
    Picks the adapter of a payment provider (Factory pattern), like AIProviderFactory and
    OAuthProviderFactory:

        PaymentProviderFactory.forName("stripe")  ->  resolvePaymentProvider(PAYMENTS, "stripe")  ->  new StripeProvider(...)

    The configuration is checked on every call (a provider turned off answers PaymentError("disabled")
    at once), and the adapter is reused while its settings stay the same. A configuration change
    empties the cache (tenshi/config/ConfigReactions.ts). useProvider() replaces one (a test double, or
    an adapter of the application's own).
*/

export class PaymentProviderFactory {
    private static readonly cache = new Map<string, IPaymentProvider>();
    private static readonly overrides = new Map<string, IPaymentProvider>();

    /** The adapter of one resolved provider. */
    static create(resolved: ResolvedPaymentProvider, fetchImpl?: PaymentFetch): IPaymentProvider {
        const options = { timeoutMs: resolved.timeoutMs, fetchImpl };
        switch (resolved.name) {
            case "fake": return new FakeProvider(resolved.settings, options);
            case "stripe": return new StripeProvider(resolved.settings, options);
            case "paypal": return new PayPalProvider(resolved.settings, options);
            case "tilopay": return new TilopayProvider(resolved.settings, options);
            case "manual": return new ManualProvider(resolved.settings, options);
            default: throw new PaymentError("unknown_provider", `The payment provider "${resolved.name}" has no adapter`);
        }
    }

    /** The adapter of the provider [name] of the configuration. Throws PaymentError when it cannot be used. */
    static forName(name: string): IPaymentProvider {
        const lower = String(name ?? "").trim().toLowerCase();
        // Checked first, also for a replacement: a provider turned off must answer 404 even in tests
        const resolved = resolvePaymentProvider(ConfigManager.getInstance().getConfig().PAYMENTS, lower);
        const override = PaymentProviderFactory.overrides.get(lower);
        if (override) return override;
        // Keyed by the settings too: a changed configuration gets a new adapter
        const key = `${lower}|${JSON.stringify(resolved.settings)}|${resolved.timeoutMs}`;
        const cached = PaymentProviderFactory.cache.get(key);
        if (cached) return cached;
        const provider = PaymentProviderFactory.create(resolved);
        PaymentProviderFactory.cache.set(key, provider);
        return provider;
    }

    /** Whether Tenshi can charge a saved payment method of [name] now (false when it is off or unknown). */
    static canChargeRecurring(name: string): boolean {
        try {
            return PaymentProviderFactory.forName(name).capabilities().recurringCharges;
        } catch {
            return false;
        }
    }

    /** Uses [provider] for [name] from now on (null removes the replacement). */
    static useProvider(name: string, provider: IPaymentProvider | null): void {
        const lower = String(name).toLowerCase();
        if (provider === null) PaymentProviderFactory.overrides.delete(lower);
        else PaymentProviderFactory.overrides.set(lower, provider);
    }

    /** Forgets the created adapters but keeps the replacements (the configuration changed while running). */
    static clearCache(): void {
        PaymentProviderFactory.cache.clear();
    }

    /** Forgets the adapters and the replacements (tests). */
    static reset(): void {
        PaymentProviderFactory.cache.clear();
        PaymentProviderFactory.overrides.clear();
    }
}
