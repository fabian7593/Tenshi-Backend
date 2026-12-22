import { CreditLedgerEntry } from "@TenshiJS/entity/CreditRecords";
import { CreditBalance, isLow } from "@TenshiJS/credits/CreditService";
import { CreditOwner } from "@TenshiJS/credits/CreditOwner";
import { Payment } from "@TenshiJS/entity/Payment";
import { toDecimalString } from "@TenshiJS/payments/Money";
import { parseMetadata } from "@TenshiJS/payments/PaymentMetadata";
import type { ClientCredits } from "@TenshiJS/builtin/credits/services/AgencyCreditService";
import { AutoPayState, isCharging, monthKey } from "@TenshiJS/credits/AutoPay";

/** 3.1.3: GET /me/credits/auto-pay: what the owner chose (null = nothing) and what it may choose, with the most it can lose. */
export function autoPayToResponse(state: AutoPayState, now: Date = new Date()): any {
    const { setting, options } = state;
    const usd = (credits: number) => Math.round(credits * options.overage.usdPerCredit * 100) / 100;
    return {
        setting: setting === null ? null : {
            mode: setting.mode, is_active: setting.is_active, pack_id: setting.pack_id,
            threshold: setting.threshold, max_per_month: setting.max_per_month, overage_limit: setting.overage_limit,
            owed: setting.owed, charges_this_month: setting.month === monthKey(now) ? setting.charges : 0,
            charging: isCharging(setting.charging_since, now), paused: setting.paused_at !== null,
            paused_at: setting.paused_at ? new Date(setting.paused_at).toISOString() : null, pause_reason: setting.pause_reason,
            max_loss_usd: setting.mode === "overage" ? usd(setting.overage_limit) : 0,
        },
        options: {
            top_up: { available: options.topUp.available, max_per_month: options.topUp.maxPerMonth },
            overage: { available: options.overage.available, plan_max: options.overage.planMax, max_loss_usd: usd(options.overage.planMax) },
            card: options.card === null ? null : { provider: options.card.provider, brand: options.card.brand, last4: options.card.last4, chargeable: options.chargeable },
        },
    };
}

/** The credits of a wallet as GET /me/credits answers them. */
export function balanceToResponse(owner: CreditOwner, balance: CreditBalance): any {
    return {
        owner: { type: owner.type, id: owner.id },
        balance: balance.balance,
        reserved: balance.reserved,
        available: balance.available,
        total: balance.total,
        low: isLow(balance),
        expiring_soon: balance.expiringSoon.map(item => ({ credits: item.credits, expires_at: item.expiresAt })),
        paid_by_agency: null,
    };
}

/** GET /me/credits in the workspace of a client whose agency pays: who pays, and what the client used. None of the numbers of the agency. */
export function clientCreditsToResponse(client: CreditOwner, credits: ClientCredits): any {
    return { owner: { type: client.type, id: client.id }, balance: null, reserved: null, available: null, total: null, low: false, expiring_soon: [], paid_by_agency: credits };
}

const ACTION_PREFIX = "action:";

/** 2.1p.2: the action of spendCredits a row is about: its reference (consume) or its reason (reserve) is "action:<code>"; null otherwise. */
export function actionOfEntry(entry: Pick<CreditLedgerEntry, "reason" | "reference">): string | null {
    for (const value of [entry.reference, entry.reason]) {
        if (typeof value === "string" && value.startsWith(ACTION_PREFIX)) return value.slice(ACTION_PREFIX.length);
    }
    return null;
}

/**
 * One row of the ledger (GET /me/credits/history). The reason of a charge is the name the action had then; [names] (code of the action ->
 * its name in the language of who reads) says it in that language. The admin gives none: it sees what was written. [clients] (client workspace ->
 * its name) says which client of the agency used the credits; [asClient]: the reader is that client, so the numbers of the agency are not answered.
 */
export function entryToResponse(entry: CreditLedgerEntry, names: ReadonlyMap<string, string> | null = null, payment: PurchasePayment | null = null,
                                clients: ReadonlyMap<string, string> = new Map(), asClient: boolean = false): any {
    const action = actionOfEntry(entry);
    return {
        id: entry.id,
        type: entry.type,
        amount: entry.amount,
        balance_after: asClient ? null : entry.balance_after,
        reserved_after: asClient ? null : entry.reserved_after,
        available_after: asClient ? null : entry.balance_after - entry.reserved_after,
        reason: (entry.type === "consume" && action !== null ? names?.get(action) : undefined) ?? entry.reason,
        reference: entry.reference,
        action,
        used_by: asClient || !entry.used_by_organization_id ? null
            : { id: entry.used_by_organization_id, name: clients.get(entry.used_by_organization_id) ?? "" },
        created_date: entry.created_date,
        payment,
    };
}

/** 2.1x. The payment of a purchase row, as the history shows it (amount in minor units, as /me/payments). */
export interface PurchasePayment {
    id: number;
    reference: string;
    amount: number;
    amount_display: string;
    currency: string;
    status: string;
    method: { type: "card" | "wallet"; brand: string | null; last4: string | null } | null;
    receipt_id: number | null;
}

const PAYMENT_PREFIX = "payment:";

/** 2.1x. The id of the payment a purchase row was bought with (its reference is "payment:<id>"), or null. */
export function paymentIdOfEntry(entry: Pick<CreditLedgerEntry, "type" | "reference">): number | null {
    if (entry.type !== "purchase" || typeof entry.reference !== "string" || !entry.reference.startsWith(PAYMENT_PREFIX)) return null;
    const id = Number(entry.reference.slice(PAYMENT_PREFIX.length));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
}

/** 2.1x. [payment] as a purchase row shows it; [receiptId] only when the viewer may read the receipts (else null). */
export function purchasePaymentToResponse(payment: Payment, receiptId: number | null): PurchasePayment {
    const kept = parseMetadata(payment.metadata).payment_method;
    const method = kept && typeof kept === "object" && (kept.brand || kept.last4 || kept.type)
        ? { type: kept.type === "wallet" ? "wallet" as const : "card" as const, brand: typeof kept.brand === "string" ? kept.brand : null, last4: typeof kept.last4 === "string" ? kept.last4 : null }
        : null;
    return {
        id: Number(payment.id), reference: payment.reference, amount: Number(payment.amount), amount_display: toDecimalString(Number(payment.amount), payment.currency),
        currency: payment.currency, status: payment.status, method, receipt_id: receiptId,
    };
}
