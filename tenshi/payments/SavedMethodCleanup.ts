import { Database } from "tenshi/persistance/TypeORMConnection";
import { EventBus, eventBus } from "tenshi/events/EventBus";
import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { insertLogBackend } from "tenshi/utils/logsUtils";

/*
    The card a provider keeps for Tenshi (Tilopay: the token of the card on file) is forgotten when it is no longer needed:

      - a subscription ends (canceled or expired, event subscription.expired)  -> removeSavedMethodOf(subscriptionId); 2.1x: a card that is
                                                                                 still one of the saved payment methods of its owner stays
      - an account is erased by privacy (BillingPrivacy)                       -> removeSavedMethods(rows read before they are cleared)

    Best effort and never a reason to fail what ended: the provider is asked (IPaymentProvider.removePaymentMethod, only the ones that hold
    a card for Tenshi have it), a failure is logged, and Tenshi forgets its own copy of the reference either way (payment_method_ref).
*/

/** A saved method to forget at its provider. */
export interface SavedMethod {
    provider: string | null;
    payment_method_ref: string | null;
}

/** Asks the provider of each method to remove it; a failure is logged and never thrown. Answers how many the provider removed. */
export async function removeSavedMethods(methods: SavedMethod[]): Promise<number> {
    let removed = 0;
    const seen = new Set<string>();
    for (const method of methods) {
        if (!method.provider || !method.payment_method_ref || seen.has(`${method.provider}:${method.payment_method_ref}`)) continue;
        seen.add(`${method.provider}:${method.payment_method_ref}`);
        try {
            const provider = PaymentProviderFactory.forName(method.provider);
            if (!provider.removePaymentMethod) continue;
            await provider.removePaymentMethod(method.payment_method_ref);
            removed++;
        } catch (error) {
            await insertLogBackend("removeSavedMethod", "SavedMethodCleanup",
                `The provider ${method.provider} did not remove a saved card: ${error instanceof Error ? error.message : String(error)}`,
                502, "ERROR", null, null).catch(() => undefined);
        }
    }
    return removed;
}

/**
 * The subscription [subscriptionId] ended: its saved method is removed at the provider and forgotten here. A method that another
 * current subscription holds with the same reference stays (it is still in use).
 */
export async function removeSavedMethodOf(subscriptionId: number): Promise<boolean> {
    const dataSource = await Database.getInstance();
    const rows: SavedMethod[] = await dataSource.query(
        "SELECT provider, payment_method_ref FROM subscriptions WHERE id = ? AND current_owner IS NULL AND payment_method_ref IS NOT NULL", [subscriptionId]);
    if (rows.length === 0) return false;
    const inUse = await dataSource.query(
        "SELECT id FROM subscriptions WHERE id <> ? AND current_owner IS NOT NULL AND payment_method_ref = ? LIMIT 1", [subscriptionId, rows[0].payment_method_ref]);
    // 2.1x: a card its owner keeps among the saved payment methods stays at the provider (the owner removes it from the list)
    const kept = await dataSource.query(
        "SELECT id FROM payment_methods WHERE provider = ? AND provider_ref = ? AND status = 'active' AND removed_at IS NULL LIMIT 1", [rows[0].provider, rows[0].payment_method_ref]);
    if (inUse.length === 0 && kept.length === 0) await removeSavedMethods(rows);
    await dataSource.query("UPDATE subscriptions SET payment_method_ref = NULL WHERE id = ? AND current_owner IS NULL", [subscriptionId]);
    return true;
}

/** Forgets the card of every subscription that ends (module payments subscribes it). */
export function registerSavedMethodCleanup(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus): void {
    bus.on("subscription.expired", async (event) => {
        await removeSavedMethodOf(event.subscriptionId);
    }, { mode: "async", name: "payments:saved-method-cleanup" });
}
