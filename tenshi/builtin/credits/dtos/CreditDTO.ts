import { CreditLedgerEntry } from "@TenshiJS/entity/CreditRecords";
import { CreditBalance } from "@TenshiJS/credits/CreditService";
import { CreditOwner } from "@TenshiJS/credits/CreditOwner";

/** The credits of a wallet as GET /me/credits answers them. */
export function balanceToResponse(owner: CreditOwner, balance: CreditBalance): any {
    return {
        owner: { type: owner.type, id: owner.id },
        balance: balance.balance,
        reserved: balance.reserved,
        available: balance.available,
        expiring_soon: balance.expiringSoon.map(item => ({ credits: item.credits, expires_at: item.expiresAt })),
    };
}

const ACTION_PREFIX = "action:";

/** 2.1p.2: the action of spendCredits a row is about: its reference (consume) or its reason (reserve) is "action:<code>"; null otherwise. */
export function actionOfEntry(entry: Pick<CreditLedgerEntry, "reason" | "reference">): string | null {
    for (const value of [entry.reference, entry.reason]) {
        if (typeof value === "string" && value.startsWith(ACTION_PREFIX)) return value.slice(ACTION_PREFIX.length);
    }
    return null;
}

/** One row of the ledger (GET /me/credits/history). */
export function entryToResponse(entry: CreditLedgerEntry): any {
    return {
        id: entry.id,
        type: entry.type,
        amount: entry.amount,
        balance_after: entry.balance_after,
        reserved_after: entry.reserved_after,
        available_after: entry.balance_after - entry.reserved_after,
        reason: entry.reason,
        reference: entry.reference,
        action: actionOfEntry(entry),
        created_date: entry.created_date,
    };
}
