import { PaymentProviderConfig, PaymentsConfig } from "tenshi/config/ConfigManager";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";

/*
    Which payment provider can be used now, from PAYMENTS of the configuration (read on every call,
    so a change applies without a restart):

        resolvePaymentProvider(config.PAYMENTS, "stripe")
          -> PaymentError("disabled")        MODULES.payments or PAYMENTS.PROVIDERS.STRIPE.ENABLED is false
          -> PaymentError("not_configured")  on, but a key is missing (the message names it and its variable)
          -> { name, settings, timeoutMs }
*/

/** The providers Tenshi has an adapter for. */
export const PAYMENT_PROVIDER_NAMES = ["fake", "stripe", "paypal", "tilopay", "manual"] as const;

/** The keys each provider needs (all of them are secrets except CLIENT_ID; see TENSHI_PAYMENTS_<NAME>_<KEY>). */
export const PROVIDER_REQUIRED_KEYS: Readonly<Record<string, ReadonlyArray<string>>> = Object.freeze({
    FAKE: ["WEBHOOK_SECRET"],
    STRIPE: ["SECRET_KEY", "WEBHOOK_SECRET"],
    PAYPAL: ["CLIENT_ID", "CLIENT_SECRET", "WEBHOOK_ID"],
    TILOPAY: ["API_USER", "API_PASSWORD", "API_KEY"],
    MANUAL: [],
});

/** The keys of the providers that are secrets (the production guard checks them). */
export const PROVIDER_SECRET_KEYS: ReadonlyArray<string> = Object.freeze([
    "SECRET_KEY", "WEBHOOK_SECRET", "CLIENT_SECRET", "API_PASSWORD", "API_KEY",
]);

export interface ResolvedPaymentProvider {
    /** Lower case ("stripe") */
    name: string;
    settings: PaymentProviderConfig;
    timeoutMs: number;
}

/** The missing keys of a provider, as messages that say what to set. */
export function missingProviderKeys(upperName: string, settings: PaymentProviderConfig | undefined): string[] {
    return (PROVIDER_REQUIRED_KEYS[upperName] ?? [])
        .filter(key => String(settings?.[key] ?? "").trim() === "")
        .map(key => `PAYMENTS.PROVIDERS.${upperName}.${key} is empty (set TENSHI_PAYMENTS_${upperName}_${key})`);
}

/** The settings of the provider [name], or a PaymentError that says why it cannot be used now. */
export function resolvePaymentProvider(payments: PaymentsConfig, name: string): ResolvedPaymentProvider {
    const lower = String(name ?? "").trim().toLowerCase();
    if (!(PAYMENT_PROVIDER_NAMES as readonly string[]).includes(lower)) {
        throw new PaymentError("unknown_provider", `Unknown payment provider "${lower.slice(0, 30)}": use one of ${PAYMENT_PROVIDER_NAMES.join(", ")}`);
    }
    const upper = lower.toUpperCase();
    const settings = payments?.PROVIDERS?.[upper];
    if (!isModuleActive("payments")) {
        throw new PaymentError("disabled", "Payments are turned off: set MODULES.payments to true");
    }
    if (!settings || settings.ENABLED !== true) {
        throw new PaymentError("disabled", `The payment provider ${lower} is turned off: set PAYMENTS.PROVIDERS.${upper}.ENABLED to true`);
    }
    const missing = missingProviderKeys(upper, settings);
    if (missing.length > 0) {
        throw new PaymentError("not_configured", `The payment provider ${lower} is not configured: ${missing.join("; ")}`);
    }
    return { name: lower, settings, timeoutMs: Number(payments.TIMEOUT_MS) || 15000 };
}
