import { Subscription } from "@TenshiJS/entity/Subscription";
import { UsageCounter } from "@TenshiJS/entity/UsageCounter";
import { Payment } from "@TenshiJS/entity/Payment";
import { BillingDetails } from "@TenshiJS/entity/BillingDetails";
import { billingDetailsToData } from "@TenshiJS/billing/BillingDetails";
import { PaymentProof } from "@TenshiJS/entity/PaymentProof";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { getFileStorage } from "@TenshiJS/services/FileStorage/FileStorageFactory";
import { paymentToResponse, proofToResponse, subscriptionToResponse } from "@TenshiJS/builtin/payments/dtos/PaymentDTO";
import { removeSavedMethods, SavedMethod } from "@TenshiJS/payments/SavedMethodCleanup";
import { isModuleLoaded } from "@TenshiJS/modules/ModuleRegistry";
import { quoteIdentifier } from "@TenshiJS/persistance/MigrationHelpers";

/*
    Subscriptions, quotas, billing details and payments of a user.

     - export: the subscriptions, the counters of the quotas, the billing details, the payments and the payment proofs uploaded
               (the receipts issued are exported by the module payments);
     - erase:  the counters and the billing details of the user (single mode) are deleted; the proofs of manual payments (personal documents) are deleted,
               their files after the commit; the subscriptions end and, like the payments, are kept with the user
               replaced by the anonymous id: the accounting of a business usually has to keep its
               payments for years (review what your laws ask: this helps to comply, it does not
               guarantee it).
*/
export const billingPrivacyHandler: PrivacyHandler = {
    name: "billing",

    async export({ userId, manager }) {
        const subscriptions = await manager.getRepository(Subscription).find({ where: { user_id: userId }, order: { id: "ASC" } });
        // The counters the user owns (single mode); in multi-tenant mode they are of the organization
        const usage = await manager.getRepository(UsageCounter).find({ where: { owner_id: userId }, order: { id: "ASC" } });
        // The payments exist only when the module payments is installed
        const withPayments = isModuleLoaded("payments");
        const payments = withPayments ? await manager.getRepository(Payment).find({ where: { user_id: userId }, order: { id: "ASC" } }) : [];
        const proofs = withPayments ? await manager.getRepository(PaymentProof).find({ where: { user_id: userId }, order: { id: "ASC" } }) : [];
        // The billing details the user owns (single mode); in multi-tenant mode they are of the organization
        const details = await manager.getRepository(BillingDetails).findOne({ where: { owner_id: userId } });
        return {
            billing_details: details ? billingDetailsToData(details) : null,
            subscriptions: subscriptions.map(subscriptionToResponse),
            usage: usage.map(row => ({ metric: row.metric, period: row.period_key, count: Number(row.count) })),
            payments: payments.map(payment => paymentToResponse(payment)),
            payment_proofs: proofs.map(proofToResponse),
        };
    },

    async erase({ userId, anonymousId, manager, afterCommit }) {
        const withPayments = isModuleLoaded("payments");
        if (withPayments) {
            const proofs = await manager.getRepository(PaymentProof).find({ where: { user_id: userId } });
            await manager.query("DELETE FROM payment_proofs WHERE user_id = ?", [userId]);
            for (const proof of proofs) {
                afterCommit(async () => { await getFileStorage().delete(proof.file_key); });
            }
        }
        await manager.query("DELETE FROM usage_counters WHERE owner_id = ?", [userId]);
        // The billing details of the user are deleted (single mode); the ones of an organization stay with it, only who saved them is forgotten
        await manager.query("DELETE FROM billing_details WHERE owner_id = ?", [userId]);
        await manager.query("UPDATE billing_details SET updated_by = ? WHERE updated_by = ?", [anonymousId, userId]);
        // The subscriptions the user owns end; one of an organization (multi-tenant) keeps going for
        // the organization: only who paid is anonymized and its saved method is forgotten
        // The cards the providers keep for these subscriptions (Tilopay) are removed there after the commit: read before they are cleared
        const savedMethods: SavedMethod[] = withPayments
            ? await manager.query("SELECT provider, payment_method_ref FROM subscriptions WHERE user_id = ? AND payment_method_ref IS NOT NULL", [userId])
            : [];
        if (savedMethods.length > 0) afterCommit(async () => { await removeSavedMethods(savedMethods); });
        await manager.query(
            "UPDATE subscriptions SET status = IF(current_owner = user_id, 'canceled', status), " +
            "ended_at = IF(current_owner = user_id, IFNULL(ended_at, ?), ended_at), current_owner = IF(current_owner = user_id, NULL, current_owner), " +
            "payment_method_ref = NULL, user_id = ? WHERE user_id = ?", [new Date(), anonymousId, userId]);
        // The trials, changes and coupons keep their rows (a trial is used once) with the anonymous id
        for (const table of ["billing_trials", "subscription_changes", "subscription_free_charges", "coupon_redemptions"]) {
            await manager.query(`UPDATE ${quoteIdentifier(table)} SET owner_id = IF(owner_id = user_id, ?, owner_id), user_id = ? WHERE user_id = ?`, [anonymousId, anonymousId, userId]);
        }
        if (withPayments) {
            await manager.query("UPDATE payments SET user_id = ?, metadata = NULL, next_action = NULL WHERE user_id = ?", [anonymousId, userId]);
        }
    },
};
