import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";

/*
    3.1.27: a provider of AI that refuses the platform itself, not one call: its key is wrong or was revoked, or the account of the
    platform there has no money left. Every customer loses the AI at once and only the platform can fix it, so it is told
    (ai.provider_refused): each process once a day per provider and reason, like a model blocked by the margin.
*/

export type ProviderRefusalReason = "key" | "balance";

/** How the providers say that the account has no money left (the text "exceeded your quota" is also a limit per minute: it does not count). */
const NO_BALANCE = /insufficient_quota|insufficient[ _]balance|credit balance is too low/i;

/** Why an answer [status] with [body] refuses the platform, or null when it only refuses the call. */
export function refusalOf(status: number, body: string): ProviderRefusalReason | null {
    if (status === 402 || ((status === 400 || status === 403 || status === 429) && NO_BALANCE.test(body))) return "balance";
    return status === 401 || status === 403 ? "key" : null;
}

/** "<provider>:<reason>" -> the last day it was told (UTC). */
const told = new Map<string, string>();

/** Tells that [provider] refused the platform (once a day). Never throws and never makes the call wait. */
export function tellProviderRefusal(provider: string, reason: ProviderRefusalReason, status: number, now: Date = new Date()): void {
    const key = `${provider}:${reason}`;
    const day = now.toISOString().slice(0, 10);
    if (told.get(key) === day) return;
    told.set(key, day);
    void eventBus.publish("ai.provider_refused", { provider, reason, status, context: systemContext() }).catch(() => undefined);
}

/** Tests: start again as if nothing was told. */
export function resetProviderRefusals(): void {
    told.clear();
}
