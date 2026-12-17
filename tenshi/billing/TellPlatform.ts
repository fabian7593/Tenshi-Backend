import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { PaymentAttentionPayload } from "tenshi/events/TenshiEvents";
import { runAfterCommit } from "tenshi/persistance/TransactionScope";
import { insertLogBackend } from "tenshi/utils/logsUtils";

/** The payment a person has to look at, and why. */
export interface PaymentAttention {
    payment: { id: number; reference: string; provider: string | null; tenant_id?: string | null };
    reason: PaymentAttentionPayload["reason"];
}

/**
 * Money came in, or went back, and a person has to look at it (ADR 0033): an error log with the details and the event
 * payment.needs_attention, which tells who manages the payments of the platform (PaymentAttentionNotices). After the commit of the
 * transaction in course, so one that is tried again tells it once, and one that rolls back tells nothing.
 */
export function tellPlatform(method: string, className: string, message: string, about: PaymentAttention): void {
    const tell = async () => {
        await insertLogBackend(method, className, message, 500, "ERROR", null, null).catch(() => undefined);
        await eventBus.publish("payment.needs_attention", {
            paymentId: Number(about.payment.id) || 0, reference: about.payment.reference, provider: about.payment.provider ?? "",
            organizationId: about.payment.tenant_id ?? null, reason: about.reason, context: systemContext(),
        }).catch(() => undefined);
    };
    if (!runAfterCommit(tell)) void tell();
}
