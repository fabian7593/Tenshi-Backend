import { CreditLedgerEntry, CreditWallet } from "@TenshiJS/entity/CreditRecords";
import { PrivacyHandler } from "@TenshiJS/privacy/PrivacyRegistry";
import { entryToResponse } from "@TenshiJS/builtin/credits/dtos/CreditDTO";

/*
    The AI credits of a user. In multi-tenant mode the wallets are of the organizations:
    a user has none of its own.

     - export: the wallet of the user and every row of its ledger;
     - erase:  the wallet is kept with the user replaced by the anonymous id (like the payments: the
               ledger is the accounting of what was bought and used, and it is insert only). Its rows
               only point to the wallet, never to the user.
     3.1.3: the automatic payment the user chose (credit_auto_pay, its payer_id): exported, and erased with the rest
     (its payer becomes the anonymous id and it stops, so nothing is charged to somebody who is gone).
*/
export const creditPrivacyHandler: PrivacyHandler = {
    name: "credits",

    async export({ userId, manager }) {
        const wallet = await manager.findOne(CreditWallet, { where: { owner_type: "user", owner_id: userId } });
        const chosen: Array<Record<string, unknown>> = await manager.query(
            "SELECT mode, is_active, pack_id, threshold, max_per_month, overage_limit, owed, paused_at, pause_reason FROM credit_auto_pay WHERE payer_id = ?", [userId]);
        if (wallet === null) return { wallet: null, ledger: [], auto_pay: chosen };
        const rows = await manager.find(CreditLedgerEntry, { where: { wallet_id: wallet.id }, order: { id: "ASC" } });
        return { wallet: { balance: wallet.balance, reserved: wallet.reserved, available: wallet.balance - wallet.reserved }, ledger: rows.map(row => entryToResponse(row)),
                 auto_pay: chosen };
    },

    async erase({ userId, anonymousId, manager }) {
        await manager.query("UPDATE credit_wallets SET owner_id = ? WHERE owner_type = 'user' AND owner_id = ?", [anonymousId, userId]);
        await manager.query("UPDATE credit_auto_pay SET payer_id = ?, is_active = 0 WHERE payer_id = ?", [anonymousId, userId]);
    },
};
