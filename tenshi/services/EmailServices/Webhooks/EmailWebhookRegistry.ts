import { EmailWebhookError, IEmailWebhookProvider } from "tenshi/services/EmailServices/Webhooks/IEmailWebhookProvider";
import { ResendWebhookProvider } from "tenshi/services/EmailServices/Webhooks/ResendWebhookProvider";

/*
    The providers of delivery webhooks by name (POST /email/webhooks/:provider). Tenshi brings "resend"; a project that sends
    with another provider registers its own at startup (an implementation of IEmailWebhookProvider).
*/
const providers = new Map<string, IEmailWebhookProvider>([["resend", new ResendWebhookProvider()]]);

/** Adds (or replaces) a provider. */
export function registerEmailWebhookProvider(provider: IEmailWebhookProvider): void {
    providers.set(provider.name.toLowerCase(), provider);
}

/** The provider of [name]; throws EmailWebhookError("unknown_provider") or ("not_configured"). */
export function emailWebhookProvider(name: string): IEmailWebhookProvider {
    const provider = providers.get(String(name ?? "").toLowerCase());
    if (!provider) throw new EmailWebhookError("unknown_provider", "There is no email webhook for that provider");
    if (!provider.isConfigured()) throw new EmailWebhookError("not_configured", "The webhook of this provider has no secret configured");
    return provider;
}

/** Tests only: the registry as Tenshi starts it. */
export function resetEmailWebhookProvidersForTests(): void {
    providers.clear();
    providers.set("resend", new ResendWebhookProvider());
}