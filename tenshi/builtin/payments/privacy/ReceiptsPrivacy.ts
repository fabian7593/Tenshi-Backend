import { Receipt } from "@TenshiJS/entity/Receipt";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { ReceiptSnapshot } from "@TenshiJS/payments/Receipts";

/*
    The receipts of a user (module payments).

     - export: the receipts the user paid (number, date, seller, buyer, lines and payment), as they were issued;
     - erase:  a receipt is an accounting document that businesses must usually keep for years, so the row stays (number, amounts,
               seller and payment): the user is replaced by the anonymous id. In single mode the buyer IS the person (the owner of the
               receipt is the user): its name, tax id, address and email inside the snapshot are removed. In multi-tenant mode the
               buyer is the company (its billing details belong to the organization), so they stay; only who paid is forgotten.
               Review what your laws ask: this helps to comply, it does not guarantee it.
*/
export const receiptsPrivacyHandler: PrivacyHandler = {
    name: "receipts",

    async export({ userId, manager }) {
        const receipts = await manager.getRepository(Receipt).find({ where: { user_id: userId }, order: { id: "ASC" } });
        return {
            receipts: receipts.map(receipt => ({
                id: receipt.id, payment_id: receipt.payment_id, ...(JSON.parse(receipt.snapshot) as ReceiptSnapshot),
            })),
        };
    },

    async erase({ userId, anonymousId, manager }) {
        // Single mode: the buyer of the receipt is the user itself
        const own = await manager.getRepository(Receipt).find({ where: { owner_id: userId, user_id: userId } });
        for (const receipt of own) {
            const snapshot = JSON.parse(receipt.snapshot) as ReceiptSnapshot;
            snapshot.buyer = { name: null, tax_id: null, address: [], email: null };
            await manager.query("UPDATE receipts SET snapshot = ?, owner_id = ?, user_id = ? WHERE id = ?", [JSON.stringify(snapshot), anonymousId, anonymousId, receipt.id]);
        }
        // Whatever remains: the user is forgotten, the company keeps its receipts
        await manager.query("UPDATE receipts SET user_id = ? WHERE user_id = ?", [anonymousId, userId]);
    },
};
