import { PaymentMethod } from "@TenshiJS/entity/PaymentMethod";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { removeSavedMethods, SavedMethod } from "@TenshiJS/payments/SavedMethodCleanup";

/*
    2.1x. The saved payment methods of a user (module payments, table payment_methods).

     - export: the methods the user owns (single mode) or added (multi-tenant: for the company): provider, type, brand, last 4, expiry,
               wallet, role and dates. Never the ref of the provider: it is not personal data of the user, and it is not shown anywhere.
     - erase:  single mode: the methods are the user's own, so each one is removed (removed_at), its card summary and its refs are cleared,
               and the provider forgets the card after the commit. Multi-tenant: the methods belong to the company and keep working; only
               who added them is forgotten (the anonymous id).
*/
export const paymentMethodsPrivacyHandler: PrivacyHandler = {
    name: "payment_methods",

    async export({ userId, manager }) {
        const rows: PaymentMethod[] = await manager.query("SELECT * FROM payment_methods WHERE (owner_id = ? OR user_id = ?) AND status = 'active' ORDER BY id", [userId, userId]);
        return {
            payment_methods: rows.map(row => ({
                id: Number(row.id), provider: row.provider, type: row.type, brand: row.brand, last4: row.last4,
                exp_month: row.exp_month === null ? null : Number(row.exp_month), exp_year: row.exp_year === null ? null : Number(row.exp_year),
                wallet: row.wallet, role: row.role, created_date: row.created_date, removed_at: row.removed_at,
            })),
        };
    },

    async erase({ userId, anonymousId, manager, afterCommit }) {
        // Single mode: the owner is the user itself; the provider forgets each card it still keeps
        const own: SavedMethod[] = (await manager.query(
            "SELECT provider, provider_ref FROM payment_methods WHERE owner_id = ? AND provider_ref IS NOT NULL AND removed_at IS NULL", [userId]))
            .map((row: { provider: string; provider_ref: string }) => ({ provider: row.provider, payment_method_ref: row.provider_ref }));
        if (own.length > 0) afterCommit(async () => { await removeSavedMethods(own); });
        await manager.query(
            "UPDATE payment_methods SET removed_at = IFNULL(removed_at, ?), role = NULL, provider_ref = NULL, provider_customer_ref = NULL, setup_ref = NULL, " +
            "next_action = NULL, brand = NULL, last4 = NULL, exp_month = NULL, exp_year = NULL, wallet = NULL, idempotency_key = NULL, owner_id = ?, user_id = ? WHERE owner_id = ?",
            [new Date(), anonymousId, anonymousId, userId]);
        // Multi-tenant: the company keeps its methods; who added them is forgotten
        await manager.query("UPDATE payment_methods SET user_id = ?, idempotency_key = NULL WHERE user_id = ?", [anonymousId, userId]);
    },
};
