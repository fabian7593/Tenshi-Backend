import { EntityManager } from "typeorm";
import { runAfterCommit } from "tenshi/persistance/TransactionScope";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";

/*
    ADR 0033: when a subscription ends or is replaced, the provider that renews it by itself (Stripe, PayPal "automatic") stops charging it.
    Always, and in ONE place:

        1. require() writes the subscription of the provider in provider_subscription_endings, inside the transaction that ends or replaces
           it in Tenshi: both are saved or none is.
        2. After the commit the provider is asked to end it (never an HTTP call inside a transaction).
        3. The job tenshi:subscriptions asks again (retry) until the provider confirms it. "It does not exist" and "it already ended" confirm it too.

    A charge that arrives meanwhile (or that was already on its way) is never lost: it is a credit of the owner (see
    SubscriptionService.applyProviderSubscriptionEvent), and the row says whose it is.
*/

/** The failures that are logged: the first one, and then one a day (the job runs every hour). */
const LOG_EVERY = 24;

export class ProviderEndings {
    constructor(private readonly repository: SubscriptionRepository) {}

    /**
     * The subscription [providerSubscriptionId] of [provider] must not charge any more ([subscriptionId]: the one of Tenshi it renewed). Inside
     * the transaction [manager]; the provider is asked after the commit. One that had ended and still charged is asked again.
     */
    async require(provider: string, providerSubscriptionId: string, subscriptionId: number | null, manager: EntityManager): Promise<void> {
        await this.repository.requireEnding(provider, providerSubscriptionId, subscriptionId, manager);
        if (!runAfterCommit(() => this.ask(provider, providerSubscriptionId))) await this.ask(provider, providerSubscriptionId);
    }

    /**
     * It ended there: the provider said so (its webhook, or the answer to what Tenshi asked). [subscriptionId]: the subscription of Tenshi that
     * forgets it, so a charge that was already on its way still finds its owner.
     */
    async confirm(provider: string, providerSubscriptionId: string, subscriptionId: number | null = null, manager?: EntityManager): Promise<void> {
        await this.repository.confirmEnding(provider, providerSubscriptionId, subscriptionId, manager);
    }

    /** Asks the provider for the ones it did not confirm yet (the job tenshi:subscriptions). Answers how many ended. */
    async retry(): Promise<number> {
        let ended = 0;
        for (const waiting of await this.repository.openEndings()) {
            if (await this.ask(waiting.provider, waiting.provider_subscription_id, Number(waiting.attempts))) ended++;
        }
        return ended;
    }

    /** Never throws: a provider that is down (or was turned off) is asked again by the job. */
    private async ask(provider: string, providerSubscriptionId: string, attempts: number = 0): Promise<boolean> {
        try {
            // A provider without cancelSubscription renews nothing by itself: there is nothing to end
            await PaymentProviderFactory.forName(provider).cancelSubscription?.(providerSubscriptionId);
            await this.confirm(provider, providerSubscriptionId);
            return true;
        } catch (error) {
            const why = error instanceof Error ? error.message : String(error);
            await this.repository.endingFailed(provider, providerSubscriptionId, why).catch(() => undefined);
            if (attempts % LOG_EVERY === 0) {
                await insertLogBackend("ask", "ProviderEndings", `${provider} did not end the subscription ${providerSubscriptionId} and could still charge it (it is asked again): ${why}`,
                    502, "ERROR", null, null).catch(() => undefined);
            }
            return false;
        }
    }
}
