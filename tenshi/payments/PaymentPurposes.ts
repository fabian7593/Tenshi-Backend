import { EntityManager } from "typeorm";
import { Payment } from "tenshi/entity/Payment";
import { Refund } from "tenshi/entity/Refund";

/*
    What a payment of another module's purpose does when it succeeds or is refunded (: the
    module credits registers "credit_pack": the credits of a pack are added when its payment
    succeeds, and a refund takes back what was not used).

        registerPaymentPurpose("credit_pack", { succeeded: grantPack, refunded: takeBackPack });

    The handlers run INSIDE the transaction of the payment, with its row locked, so the payment and
    what it gives change together or not at all. PaymentService.applyStatus is the only way a
    payment becomes "succeeded" (the answer of the provider, a webhook, the reconciliation and a
    manual approval all go through it) and it does nothing when the payment already is: a handler
    runs once per payment. The handlers should still be idempotent (a unique key of their own).
*/

export interface PaymentPurposeHandler {
    succeeded(payment: Payment, manager: EntityManager): Promise<void>;
    refunded(payment: Payment, refund: Refund, manager: EntityManager): Promise<void>;
}

const handlers = new Map<string, PaymentPurposeHandler>();

/** [handler] runs for the payments of [purpose] from now on (registering again replaces it). */
export function registerPaymentPurpose(purpose: string, handler: PaymentPurposeHandler): void {
    handlers.set(purpose, handler);
}

/** The handler of [purpose], or null (subscriptions are handled by billing itself). */
export function paymentPurposeHandler(purpose: string): PaymentPurposeHandler | null {
    return handlers.get(purpose) ?? null;
}
