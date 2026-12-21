import { randomUUID } from "crypto";
import { EntityManager } from "typeorm";
import { ListQuery } from "tenshi/generics/ListQuery";
import ConfigManager from "tenshi/config/ConfigManager";
import { withTransaction } from "tenshi/persistance/Transaction";
import { withoutTenant } from "tenshi/tenancy/TenantContext";
import { CreditEntryType, CreditLedgerEntry, CreditReservation, CreditWallet } from "tenshi/entity/CreditRecords";
import { Payment } from "tenshi/entity/Payment";
import { Refund } from "tenshi/entity/Refund";
import { outsideTransaction } from "tenshi/persistance/TransactionScope";
import { eventBus } from "tenshi/events/EventBus";
import { systemContext } from "tenshi/events/EventContext";
import { BillingPeriodEventPayload, CreditsExhaustedPayload } from "tenshi/events/TenshiEvents";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { getPlan, getPrice } from "tenshi/billing/Plans";
import { CreditRepository, ExpiringLot, LongPeriod } from "tenshi/credits/CreditRepository";
import { CreditOwner, organizationOwner, ownerOfPeriod, userOwner } from "tenshi/credits/CreditOwner";
import { clientRefusal } from "tenshi/credits/CreditPayer";
import { FreePlanCredits } from "tenshi/credits/FreePlanCredits";
import { CreditError } from "tenshi/credits/CreditErrors";
import { chargeScope, holdInScope } from "tenshi/credits/CreditScope";
import { addMonths, carryOf, monthSlot, refundShare, startedSlots, takePlan, trialCredits } from "tenshi/credits/CreditMath";
import { getMarginService } from "tenshi/ai/margin/MarginService";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";

/*
    The wallet of AI credits of an owner. Every movement is ONE transaction with the
    wallet locked (SELECT ... FOR UPDATE), so two movements of one wallet never overlap, and writes
    a row of the insert-only ledger (credit_ledger) with a unique idempotency key:

        grant      the credits of a period of the plan (key "period:<id>", once per period)
        purchase   a pack whose payment succeeded (key "payment:<id>", once per payment)
        reserve    an AI call holds its estimate before it is made (not enough = insufficient_credits)
        release    the hold ends (the call ended, failed, or the job found it expired)
        consume    what the call really used (never more than what is available: never below 0)
        refund     a refund of a pack takes back its share, only what is left unused of that pack
        expire     the credits of a period that ended (CREDITS.ROLLOVER false), what is left of them; a pack
                   after CREDITS.PACK_EXPIRY_MONTHS; what a plan keeps (rollover_max) passes to the next
                   period instead (3.1.3)
        adjust     an admin adds or takes credits (with a reason; always audited)

    The clients of an agency use the wallet of the agency (CreditPayer.ts): the row says which client used them. The plan everybody starts
    with gives its credits each month without a subscription (FreePlanCredits.ts).

    The available credits are balance - reserved = the sum of the amounts of the ledger. The credits
    are used in order: first the ones that expire first (the period), the ones that never expire
    (packs, adjustments) last.

    The rule of a refund of a pack: the refund takes back the same share of the pack's credits as it
    is of the payment (rounded up: a full refund takes the whole pack), but never more than what is
    left unused of that pack, nor more than what is available now (the credits already used or held
    by a running call are not taken back). So the balance never goes below 0.

    F1 hook: setReservationCheck() runs before every reservation with the wallet locked (balance,
    reserved, the purpose and the agent run of the call); it throws to stop the call (the pause at
    N % of the credits of).
*/

/** The credits of a wallet as GET /me/credits shows them. */
export interface CreditBalance {
    balance: number;
    reserved: number;
    available: number;
    /** 3.1.27: what the available ones are part of: the credits of the period (used or not) and of the packs not used up yet */
    total: number;
    /** The credits that expire within CREDITS.EXPIRING_SOON_DAYS, by date */
    expiringSoon: Array<{ credits: number; expiresAt: Date }>;
}

/** Whether most of the credits are used (CREDITS.LOW_NOTICE_PERCENT, 0 = never says so): the notice and the screen use the same rule. */
export function isLow(balance: Pick<CreditBalance, "available" | "total">): boolean {
    const percent = ConfigManager.getInstance().getConfig().CREDITS.LOW_NOTICE_PERCENT;
    return percent > 0 && balance.total > 0 && (balance.total - balance.available) * 100 >= percent * balance.total;
}

/** A movement that adds credits (it creates a lot). */
export interface CreditGrant {
    type: "grant" | "purchase" | "adjust" | "overage";
    credits: number;
    reason: string;
    reference: string | null;
    /** Unique: the same key never adds twice */
    key: string;
    /** null = they never expire */
    expiresAt: Date | null;
    paymentId: number | null;
    createdBy: string | null;
}

/** What one ledger row says (its numbers come from the wallet). */
interface Movement {
    reason: string;
    reference: string | null;
    key: string;
    createdBy: string | null;
    /** The client workspace that used them (null: the owner of the wallet) */
    usedBy?: string | null;
}

/** The state a reservation check sees. */
export interface ReservationState {
    owner: CreditOwner;
    /** The wallet (credit_wallets.id), locked while the check runs */
    walletId: number;
    balance: number;
    reserved: number;
    available: number;
    /** The credits the call wants to hold */
    amount: number;
    purpose: string;
    runId: string | null;
    /** 3.1.5: the person who made the call (null: the system), for the monthly caps of each person */
    userId: string | null;
    /** The client workspace the call is of, when its agency pays (null: the owner of the wallet) */
    usedBy?: string | null;
}

/** Runs before every reservation (: the pause at N % of the credits). Throw to stop the call. */
export type ReservationCheck = (state: ReservationState) => void | Promise<void>;

let reservationCheck: ReservationCheck | null = null;

/** F1 hook: [check] runs before every reservation from now on (null = none). */
export function setReservationCheck(check: ReservationCheck | null): void {
    reservationCheck = check;
}

/** 3.1.3: the automatic payments of the wallets (tenshi/credits/AutoPay.ts), kept apart from the payments. */
export interface AutoPayHooks {
    /**
     * Inside a reservation, with the wallet locked: throws CreditError when a failed charge of the overage paused the
     * AI; else answers the credits the overage lends now for the [missing] ones (0 = none).
     */
    lend(manager: EntityManager, wallet: CreditWallet, missing: number): Promise<number>;
    /** After a call used credits (outside its transaction): buys a pack when the wallet is low. It never throws. */
    used(walletId: number): void;
    /** 3.1.27: what the automatic payment of a wallet that ran out does: "pays" (a pack is on its way), or why nothing comes. */
    onEmpty(walletId: number): Promise<{ state: "pays" | CreditsExhaustedPayload["autoPay"]; limit: number | null }>;
}

let autoPay: AutoPayHooks | null = null;

/** 3.1.3: the automatic payments from now on (null = none). */
export function setAutoPayHooks(hooks: AutoPayHooks | null): void {
    autoPay = hooks;
}

/** The most rows one run of the job handles (the rest waits for the next run). */
const MAINTENANCE_BATCH = 500;

/** 3.1.3: why the credits of a lot expired, by where they came from. */
const EXPIRE_REASONS: Readonly<Record<string, string>> = {
    grant: "the period of these credits ended",
    purchase: "the pack expired (CREDITS.PACK_EXPIRY_MONTHS)",
    rollover: "the credits kept from an earlier period expired",
    adjust: "these credits expired",
};

export class CreditService {
    constructor(readonly repository: CreditRepository = new CreditRepository()) {}

    //*************************************** */
    //   Reading
    //*************************************** */

    async balanceOf(owner: CreditOwner, now: Date = new Date()): Promise<CreditBalance> {
        const wallet = await this.repository.findWallet(owner);
        if (wallet === null) return { balance: 0, reserved: 0, available: 0, total: 0, expiringSoon: [] };
        const days = ConfigManager.getInstance().getConfig().CREDITS.EXPIRING_SOON_DAYS;
        return {
            balance: wallet.balance, reserved: wallet.reserved, available: wallet.balance - wallet.reserved,
            total: Math.max(wallet.balance, await this.repository.validCredits(wallet.id, now)),
            expiringSoon: await this.repository.expiringBefore(wallet.id, new Date(now.getTime() + days * 86_400_000)),
        };
    }

    /** A page of the ledger of [owner], newest first; without [holds], the reserve and release rows are left out. */
    async history(owner: CreditOwner, page: number, size: number, list: ListQuery | null = null, holds: boolean = true): Promise<{ rows: CreditLedgerEntry[]; total: number }> {
        const wallet = await this.repository.findWallet(owner);
        return wallet === null ? { rows: [], total: 0 } : this.repository.entriesOf(wallet.id, page, size, list, holds);
    }

    //*************************************** */
    //   Credits in
    //*************************************** */

    /** Adds credits once per [grant.key]: false = that key was already used (nothing changes). */
    async grant(owner: CreditOwner, grant: CreditGrant): Promise<boolean> {
        await this.repository.ensureWallet(owner);
        return withTransaction(async (manager) => {
            const wallet = await this.repository.lockWallet(manager, owner);
            return this.grantLocked(manager, wallet, grant);
        });
    }

    /** The same inside the transaction [manager] that locked [wallet]. */
    async grantLocked(manager: EntityManager, wallet: CreditWallet, grant: CreditGrant): Promise<boolean> {
        if (await this.repository.entryByKey(manager, grant.key) !== null) return false;
        await this.addCredits(manager, wallet, grant);
        await this.repository.saveNumbers(manager, wallet);
        return true;
    }

    /**
     * The credits of the plan for a period that started (billing.period_started), once per period. 3.1.3: a
     * period longer than a month gives its first month now (the job gives the next ones, grantDueMonths),
     * and a free trial gets them only within CREDITS.TRIAL_AI_BUDGET_USD (trialCredits).
     */
    async grantPeriod(event: BillingPeriodEventPayload): Promise<boolean> {
        const credits = await this.creditsOfPeriod(event.planCode, await this.repository.isTrial(event.subscriptionId));
        if (credits <= 0) return false;
        const slot = monthSlot(new Date(event.periodStart), new Date(event.periodEnd), 0);
        return this.grant(ownerOfPeriod(event), {
            type: "grant", credits, reason: `plan ${event.planCode}`, reference: `period:${event.periodId}`, key: `period:${event.periodId}`,
            expiresAt: this.periodExpiry(slot.to), paymentId: null, createdBy: null,
        });
    }

    /** 3.1.3: the months of the long periods (an annual plan) that began and have no credits yet. Answers how many grants. */
    async grantDueMonths(now: Date = new Date()): Promise<number> {
        let granted = 0;
        for (const period of await this.repository.longPeriods(now, MAINTENANCE_BATCH)) {
            for (let index = 1; index < startedSlots(period.start, period.end, now); index++) {
                if (await this.grantMonth(period, index)) granted++;
            }
        }
        return granted;
    }

    private async grantMonth(period: LongPeriod, index: number): Promise<boolean> {
        const credits = await this.creditsOfPeriod(period.planCode, period.trial);
        if (credits <= 0) return false;
        const owner = period.tenantId ? organizationOwner(period.ownerId) : userOwner(period.ownerId);
        return this.grant(owner, {
            type: "grant", credits, reason: `plan ${period.planCode} (month ${index + 1})`, reference: `period:${period.periodId}:m${index}`,
            key: `period:${period.periodId}:m${index}`, expiresAt: this.periodExpiry(monthSlot(period.start, period.end, index).to), paymentId: null, createdBy: null,
        });
    }

    /** The AI credits a month of [planCode] gives; in a free trial, only what CREDITS.TRIAL_AI_BUDGET_USD pays. */
    private async creditsOfPeriod(planCode: string, trial: boolean): Promise<number> {
        const credits = Number((await getPlan(planCode))?.credits.ai ?? 0);
        if (credits <= 0 || !trial) return credits;
        const worst = isModuleActive("credits") ? (await getMarginService().report()).worstUsdPerCredit : 0;
        return trialCredits(credits, ConfigManager.getInstance().getConfig().CREDITS.TRIAL_AI_BUDGET_USD, worst);
    }

    /** When the credits of a period expire (never with CREDITS.ROLLOVER: they add up). */
    private periodExpiry(end: Date): Date | null {
        return ConfigManager.getInstance().getConfig().CREDITS.ROLLOVER ? null : end;
    }

    /**
     * 3.1.3: what the plan kept (lots "rollover") is lost when the plan goes down, is canceled or expires.
     * Answers the credits that expired (what running calls hold expires on the next run of the job).
     */
    async forfeitRollover(owner: CreditOwner, reason: string): Promise<number> {
        const wallet = await this.repository.findWallet(owner);
        if (wallet === null) return 0;
        let expired = 0;
        for (const lot of await this.repository.lotsOfSource(wallet.id, "rollover")) {
            expired += await this.expireLot(lot.id, wallet.id, new Date(), reason);
        }
        return expired;
    }

    //*************************************** */
    //   Around an AI call
    //*************************************** */

    /**
     * Holds [amount] credits for a call of [userId] (CreditError "insufficient_credits" when they are not available, "cap_reached"
     * when a monthly cap of the owner would be passed: the check of the reservations decides it with the wallet locked).
     * 3.1.14: [lotSource] = only the lots of that source pay it ("purchase": a free plan that uses a model that costs money
     * with the credits it bought); nothing is lent for it. [usedBy] = the client workspace the call is of, when [owner] is the agency
     * that pays for it (CreditPayer.ts): a refusal of the wallet says to ask the agency, with none of its numbers.
     */
    async reserve(owner: CreditOwner, amount: number, purpose: string, runId: string | null, userId: string | null = null,
                  lotSource: string | null = null, usedBy: string | null = null): Promise<CreditReservation> {
        try {
            return await this.hold(owner, amount, purpose, runId, userId, lotSource, usedBy);
        } catch (error) {
            throw usedBy === null ? error : await clientRefusal(error, owner.id);
        }
    }

    private async hold(owner: CreditOwner, amount: number, purpose: string, runId: string | null, userId: string | null,
                       lotSource: string | null, usedBy: string | null): Promise<CreditReservation> {
        // 3.1.26: the cap of the running work, when it has one
        holdInScope(amount);
        await this.repository.ensureWallet(owner);
        return withTransaction(async (manager) => {
            const wallet = await this.repository.lockWallet(manager, owner);
            let available = wallet.balance - wallet.reserved;
            if (lotSource !== null) {
                const bought = await this.repository.freeCreditsFrom(manager, wallet.id, lotSource);
                if (amount > Math.min(bought, available)) {
                    throw new CreditError("insufficient_credits", `A free plan pays this AI model only with the credits it bought: it needs ${amount} ` +
                        `and ${Math.min(bought, available)} are left. Buy a pack (GET /me/credits/packs) or use a model that costs nothing`).withAvailable(Math.min(bought, available));
                }
            }
            // 3.1.3: the overage lends what is missing (used now, paid later), or the AI waits for a failed charge
            const lent = autoPay !== null && lotSource === null ? await autoPay.lend(manager, wallet, Math.max(0, amount - available)) : 0;
            if (lent > 0) {
                await this.addCredits(manager, wallet, {
                    type: "overage", credits: lent, reason: "overage: used now, paid later", reference: null,
                    key: `overage:${wallet.id}:${randomUUID()}`, expiresAt: null, paymentId: null, createdBy: null,
                });
                available += lent;
            }
            if (reservationCheck !== null) {
                await reservationCheck({ owner, walletId: wallet.id, balance: wallet.balance, reserved: wallet.reserved, available, amount, purpose, runId, userId, usedBy });
            }
            if (amount > available) {
                this.tellExhausted(owner, wallet.id, available, amount);
                throw new CreditError("insufficient_credits", `This needs ${amount} AI credits and ${available} are available: ` +
                    "buy a pack (GET /me/credits/packs) or wait for the next period of the plan").withAvailable(available);
            }
            const minutes = ConfigManager.getInstance().getConfig().CREDITS.RESERVATION_MINUTES;
            const reservation = await this.repository.insertReservation(manager, {
                wallet_id: wallet.id, tenant_id: wallet.tenant_id, amount, purpose: purpose.slice(0, 100), run_id: runId,
                user_id: userId === null ? null : userId.slice(0, 100), expires_at: new Date(Date.now() + minutes * 60_000), lot_source: lotSource,
                used_by_organization_id: usedBy,
            });
            wallet.reserved += amount;
            await this.write(manager, wallet, "reserve", -amount, { reason: purpose, reference: `reservation:${reservation.id}`, key: `reserve:${reservation.id}`, createdBy: null, usedBy });
            await this.repository.saveNumbers(manager, wallet);
            return reservation;
        });
    }

    /**
     * 3.1.27: the wallet [walletId] had not enough credits: credits.exhausted, once until credits come in again, so who pays knows that the
     * AI of the company stopped even when somebody else was using it. Nothing is told while an automatic purchase is on its way. Outside the
     * transaction that rolls back, in the background: the refusal never waits for it nor changes because of it.
     */
    private tellExhausted(owner: CreditOwner, walletId: number, available: number, needed: number): void {
        const tell = async (): Promise<void> => {
            const auto = autoPay === null ? { state: "none" as const, limit: null } : await autoPay.onEmpty(walletId);
            if (auto.state === "pays" || !(await this.repository.claimExhausted(walletId, new Date()))) return;
            await eventBus.publish("credits.exhausted", {
                walletId, ownerType: owner.type, ownerId: owner.id, organizationId: owner.type === "organization" ? owner.id : null,
                available: Math.max(0, available), needed, autoPay: auto.state, autoPayLimit: auto.limit, context: systemContext(),
            });
        };
        void outsideTransaction(tell).catch((error: unknown) => insertLogBackend("tellExhausted", "CreditService",
            `credits.exhausted could not be published: ${error instanceof Error ? error.message : String(error)}`, null, "ERROR", null, null).catch(() => undefined));
    }

    /**
     * Most of the credits of [walletId] are used (CREDITS.LOW_NOTICE_PERCENT of the ones that count now: the period and the packs with
     * something left): credits.low, once until there are enough again. Not while an automatic purchase is on its way, and not when none are
     * left (credits.exhausted says it). In the background: a call never waits for it nor fails because of it.
     */
    private tellLow(walletId: number): void {
        const percent = ConfigManager.getInstance().getConfig().CREDITS.LOW_NOTICE_PERCENT;
        const tell = async (): Promise<void> => {
            const wallet = await this.repository.walletById(walletId);
            if (wallet === null) return;
            const available = wallet.balance - wallet.reserved;
            const total = Math.max(wallet.balance, await this.repository.validCredits(walletId, new Date()));
            if (total <= 0) return;
            if (!isLow({ available, total })) {
                if (wallet.low_notified_at !== null) await this.repository.clearLow(walletId);
                return;
            }
            if (available <= 0 || wallet.low_notified_at !== null) return;
            if (autoPay !== null && (await autoPay.onEmpty(walletId)).state === "pays") return;
            if (!(await this.repository.claimLow(walletId, new Date()))) return;
            await eventBus.publish("credits.low", {
                walletId, ownerType: wallet.owner_type, ownerId: wallet.owner_id, organizationId: wallet.owner_type === "organization" ? wallet.owner_id : null,
                available, total, usedPercent: Math.floor(((total - available) * 100) / total), context: systemContext(),
            });
        };
        if (percent <= 0) return;
        void outsideTransaction(() => withoutTenant("the notice of low credits", tell)).catch((error: unknown) => insertLogBackend("tellLow", "CreditService",
            `credits.low could not be published: ${error instanceof Error ? error.message : String(error)}`, null, "ERROR", null, null).catch(() => undefined));
    }

    /**
     * The call of [reservationId] ended and used [credits]: they are charged and the hold is freed.
     * Never more than what is available (the balance never goes below 0). Answers what was charged;
     * the same reservation settled again charges nothing more.
     */
    async settle(reservationId: number, credits: number, reason: string, reference: string | null): Promise<number> {
        let walletId = 0;
        const charged = await withTransaction(async (manager) => {
            const { wallet, reservation } = await this.lockReservation(manager, reservationId);
            walletId = wallet.id;
            if (reservation.status === "settled") return reservation.consumed;
            // An expired reservation was already freed by the job: only the real usage is charged
            await this.freeHold(manager, wallet, reservation, reason);
            let charged = Math.min(credits, wallet.balance - wallet.reserved);
            // 3.1.14: a call paid only by the lots of one source takes nothing from the others
            const source = reservation.lot_source ?? null;
            if (source !== null) {
                const lots = await this.repository.lotsWithCredits(manager, wallet.id, source);
                charged = Math.min(charged, lots.reduce((sum, lot) => sum + lot.remaining, 0));
            }
            if (charged > 0) {
                await this.takeFromLots(manager, wallet, charged, source);
                await this.write(manager, wallet, "consume", -charged, { reason, reference, key: `consume:${reservation.id}`, createdBy: null,
                                                                              usedBy: reservation.used_by_organization_id });
            }
            await this.repository.closeReservation(manager, reservation.id, "settled", charged);
            await this.repository.saveNumbers(manager, wallet);
            return charged;
        });
        // 3.1.3: a wallet that went low buys its pack by itself (the top-up)
        if (charged > 0 && autoPay !== null) autoPay.used(walletId);
        if (charged > 0) this.tellLow(walletId);
        chargeScope(charged);
        return charged;
    }

    /** Frees the hold of a call that failed ("released") or never ended ("expired", the job). false = it was not active. */
    async release(reservationId: number, status: "released" | "expired"): Promise<boolean> {
        return withTransaction(async (manager) => {
            const { wallet, reservation } = await this.lockReservation(manager, reservationId);
            if (reservation.status !== "active") return false;
            await this.freeHold(manager, wallet, reservation, status === "expired" ? "the call never ended" : "the call failed");
            await this.repository.closeReservation(manager, reservation.id, status, 0);
            await this.repository.saveNumbers(manager, wallet);
            return true;
        });
    }

    /**
     * Frees every hold of the run [runId] that is still active (its calls that never ended: the
     * worker stopped in the middle of a call). A run that fails, pauses or is closed gives its
     * reserved credits back at once instead of waiting for the job. Answers how many were freed.
     */
    async releaseRun(runId: string): Promise<number> {
        let released = 0;
        for (const id of await this.repository.activeReservationsOfRun(runId)) {
            if (await this.release(id, "released")) released++;
        }
        return released;
    }

    //*************************************** */
    //   Payments of packs and admins
    //*************************************** */

    /** A refund of the payment of a pack (inside the transaction of the payment): see the rule at the top. Answers what it took back. */
    async takeBackPurchase(payment: Payment, refund: Refund): Promise<number> {
        return withTransaction(async (manager) => {
            const key = `refund:${refund.id}`;
            const found = await this.repository.lotOfPayment(manager, payment.id);
            // No lot: the credits were never added; the same refund again: nothing more
            if (found === null || await this.repository.entryByKey(manager, key) !== null) return 0;
            const wallet = await this.repository.lockWalletById(manager, found.wallet_id);
            const lot = await this.repository.lockLot(manager, found.id);
            const taken = Math.min(refundShare(lot.credits, Number(payment.amount), Number(refund.amount)), lot.remaining, wallet.balance - wallet.reserved);
            if (taken <= 0) return 0;
            await this.repository.setLotRemaining(manager, lot.id, lot.remaining - taken);
            wallet.balance -= taken;
            await this.write(manager, wallet, "refund", -taken, { reason: "the payment of the pack was refunded", reference: `payment:${payment.id}`, key, createdBy: null });
            await this.repository.saveNumbers(manager, wallet);
            return taken;
        });
    }

    /**
     * An admin adds ([amount] > 0) or takes (< 0) credits, once per [key]: the same key with another
     * request is refused (idempotency_key_reused); taking more than what is available is refused
     * (below_zero). The movement is a new row "adjust" (the ledger is never edited).
     */
    async adjust(owner: CreditOwner, amount: number, reason: string, adminId: string, key: string): Promise<{ entry: CreditLedgerEntry; created: boolean }> {
        await this.repository.ensureWallet(owner);
        return withTransaction(async (manager) => {
            const wallet = await this.repository.lockWallet(manager, owner);
            const previous = await this.repository.entryByKey(manager, key);
            if (previous !== null) {
                if (`${previous.wallet_id}|${previous.amount}|${previous.reason}` !== `${wallet.id}|${amount}|${reason}`) {
                    throw new CreditError("idempotency_key_reused", "This Idempotency-Key was already used with a different adjustment");
                }
                return { entry: previous, created: false };
            }
            const movement = { reason, reference: `admin:${adminId}`, key, createdBy: adminId };
            if (amount > 0) {
                await this.addCredits(manager, wallet, { type: "adjust", credits: amount, ...movement, expiresAt: null, paymentId: null });
            } else {
                if (-amount > wallet.balance - wallet.reserved) {
                    throw new CreditError("below_zero", `Only ${wallet.balance - wallet.reserved} credits are available: an adjustment cannot leave less than 0`);
                }
                await this.takeFromLots(manager, wallet, -amount);
                await this.write(manager, wallet, "adjust", amount, movement);
            }
            await this.repository.saveNumbers(manager, wallet);
            return { entry: (await this.repository.entryByKey(manager, key)) as CreditLedgerEntry, created: true };
        });
    }

    /**
     * B7: the owner closes (its organization closes): every available credit is lost, once per [key] (the same key
     * never takes twice; it answers 0). What a running call holds is not taken (it ends and the wallet stays closed).
     * The movement is a row "expire" of the ledger (never edited). Answers the credits lost.
     */
    async forfeit(owner: CreditOwner, reason: string, key: string): Promise<number> {
        if (await this.repository.findWallet(owner) === null) return 0;
        return withTransaction(async (manager) => {
            const wallet = await this.repository.lockWallet(manager, owner);
            if (await this.repository.entryByKey(manager, key) !== null) return 0;
            const amount = wallet.balance - wallet.reserved;
            if (amount <= 0) return 0;
            await this.takeFromLots(manager, wallet, amount);
            await this.write(manager, wallet, "expire", -amount, { reason, reference: `owner:${owner.type}:${owner.id}`, key, createdBy: null });
            await this.repository.saveNumbers(manager, wallet);
            return amount;
        });
    }

    //*************************************** */
    //   The job (tenshi:credits)
    //*************************************** */

    /** Releases the reservations that expired (a call that never ended), expires what is left of the periods that ended and tells what expires soon. */
    async runMaintenance(now: Date = new Date()): Promise<{ released: number; expired: number }> {
        return withoutTenant("credits maintenance", async () => {
            let released = 0;
            for (const id of await this.repository.dueReservations(now, MAINTENANCE_BATCH)) {
                if (await this.release(id, "expired")) released++;
            }
            let expired = 0;
            for (const due of await this.repository.dueLots(now, MAINTENANCE_BATCH)) {
                expired += await this.expireLot(due.id, due.wallet_id, now);
            }
            // 3.1.3: the next month of an annual plan
            await this.grantDueMonths(now);
            // The month of the owners on the plan everybody starts with
            await new FreePlanCredits(this).grantDue(now);
            await this.tellExpiring(now);
            return { released, expired };
        });
    }

    /**
     * 3.1.27: credits.expiring for the credits somebody bought that expire within CREDITS.EXPIRY_NOTICE_DAYS (0 = no notice): paid money
     * never disappears without a word. Once per lot; the ones of a wallet that come together go in one notice, with their first date.
     */
    private async tellExpiring(now: Date): Promise<void> {
        const days = ConfigManager.getInstance().getConfig().CREDITS.EXPIRY_NOTICE_DAYS;
        if (days <= 0) return;
        const byWallet = new Map<number, ExpiringLot[]>();
        for (const lot of await this.repository.boughtExpiringSoon(now, days, MAINTENANCE_BATCH)) {
            if (await this.repository.claimExpiryNotice(lot.id, now)) byWallet.set(lot.walletId, [...byWallet.get(lot.walletId) ?? [], lot]);
        }
        for (const [walletId, [first, ...rest]] of byWallet) {
            await eventBus.publish("credits.expiring", {
                walletId, ownerType: first.ownerType, ownerId: first.ownerId, organizationId: first.ownerType === "organization" ? first.ownerId : null,
                credits: rest.reduce((sum, lot) => sum + lot.credits, first.credits), expiresAt: first.expiresAt.toISOString(), context: systemContext(),
            });
        }
    }

    /**
     * Expires what is left of a lot whose date passed, but keeps what the running calls hold (the
     * next run expires it once they end): the available credits never go below 0. 3.1.3: what the
     * plan keeps passes to a lot "rollover" of the next period instead (never with a [reason]: the
     * plan went down or ended).
     */
    private async expireLot(lotId: number, walletId: number, now: Date, reason: string | null = null): Promise<number> {
        return withTransaction(async (manager) => {
            const wallet = await this.repository.lockWalletById(manager, walletId);
            const lot = await this.repository.lockLot(manager, lotId);
            const free = Math.min(lot.remaining, wallet.balance - wallet.reserved);
            if (free <= 0) return 0;
            const carry = reason === null && lot.source === "grant" ? await this.carryOfLot(manager, wallet, lot, free, now) : null;
            const amount = free - (carry?.credits ?? 0);
            await this.repository.setLotRemaining(manager, lot.id, lot.remaining - free);
            if (carry !== null && carry.credits > 0) {
                await this.repository.insertLot(manager, {
                    wallet_id: wallet.id, tenant_id: wallet.tenant_id, ledger_id: lot.ledger_id, source: "rollover", payment_id: null,
                    credits: carry.credits, remaining: carry.credits, expires_at: carry.until,
                });
            }
            if (amount > 0) {
                wallet.balance -= amount;
                const why = reason ?? EXPIRE_REASONS[lot.source] ?? EXPIRE_REASONS.grant;
                await this.write(manager, wallet, "expire", -amount, {
                    reason: carry !== null && carry.credits > 0 ? `${why} (${carry.credits} passed to the next period)` : why,
                    reference: `lot:${lot.id}`, key: `expire:${lot.id}:${lot.remaining}`, createdBy: null,
                });
            }
            await this.repository.saveNumbers(manager, wallet);
            return amount;
        });
    }

    /**
     * 3.1.3: what a lot of a period passes to the next one. Only while the subscription is paid and active on
     * the same plan, or on one that gives at least as many credits (it went up), and the plan keeps credits
     * (rollover_max): up to that number, counting what it already carries. A trial or a free period keeps nothing.
     */
    private async carryOfLot(manager: EntityManager, wallet: CreditWallet, lot: { ledger_id: number }, free: number, now: Date): Promise<{ credits: number; until: Date } | null> {
        const period = await this.repository.periodOfEntry(manager, lot.ledger_id);
        if (period === null || period.paused || (period.status !== "active" && period.status !== "past_due")) return null;
        const [plan, before, price] = await Promise.all([getPlan(period.planCode), getPlan(period.periodPlan), period.priceId === null ? null : getPrice(period.priceId)]);
        const keep = Number(plan?.creditsRollover?.ai ?? 0);
        if (keep <= 0 || !price || price.amount <= 0) return null;
        if (period.planCode !== period.periodPlan && Number(plan?.credits.ai ?? 0) < Number(before?.credits.ai ?? 0)) return null;
        const credits = carryOf(free, keep, await this.repository.carriedCredits(manager, wallet.id, now));
        if (credits <= 0) return null;
        // Until the end of the month of the period that runs now (or a month from now while its renewal is being charged)
        const until = period.currentEnd > now
            ? monthSlot(period.currentStart, period.currentEnd, startedSlots(period.currentStart, period.currentEnd, now) - 1).to
            : addMonths(now, 1);
        return { credits, until };
    }

    //*************************************** */
    //   Pieces of a movement (the wallet is locked)
    //*************************************** */

    private async addCredits(manager: EntityManager, wallet: CreditWallet, grant: CreditGrant): Promise<void> {
        wallet.balance += grant.credits;
        // 3.1.27: what the overage lends is gone at once; any other credits end "they ran out"
        if (wallet.exhausted_notified_at && grant.type !== "overage") await this.repository.clearExhausted(manager, wallet.id);
        const ledgerId = await this.write(manager, wallet, grant.type, grant.credits, grant);
        await this.repository.insertLot(manager, {
            wallet_id: wallet.id, tenant_id: wallet.tenant_id, ledger_id: ledgerId, source: grant.type, payment_id: grant.paymentId,
            credits: grant.credits, remaining: grant.credits, expires_at: grant.expiresAt,
        });
    }

    /** Takes [amount] from the lots of [wallet] in the order they are used (3.1.14: [source] = only the lots of that source). */
    private async takeFromLots(manager: EntityManager, wallet: CreditWallet, amount: number, source: string | null = null): Promise<void> {
        const lots = await this.repository.lotsWithCredits(manager, wallet.id, source);
        for (const step of takePlan(lots, amount)) {
            const lot = lots.find(item => item.id === step.id) as { remaining: number };
            await this.repository.setLotRemaining(manager, step.id, lot.remaining - step.take);
        }
        wallet.balance -= amount;
    }

    /** The hold of an active reservation ends (a release row). */
    private async freeHold(manager: EntityManager, wallet: CreditWallet, reservation: CreditReservation, reason: string): Promise<void> {
        if (reservation.status !== "active") return;
        wallet.reserved -= reservation.amount;
        await this.write(manager, wallet, "release", reservation.amount, { reason, reference: `reservation:${reservation.id}`, key: `release:${reservation.id}`, createdBy: null,
                                                                             usedBy: reservation.used_by_organization_id });
    }

    /** The reservation and its wallet, locked: the wallet first (the same order as reserve(), no deadlock between them). */
    private async lockReservation(manager: EntityManager, id: number): Promise<{ wallet: CreditWallet; reservation: CreditReservation }> {
        const found = await this.repository.findReservation(manager, id);
        if (found === null) throw new CreditError("not_found", `The reservation ${id} does not exist`);
        const wallet = await this.repository.lockWalletById(manager, found.wallet_id);
        return { wallet, reservation: await this.repository.lockReservation(manager, id) };
    }

    /** A new row of the ledger with the numbers of the wallet after it. */
    private async write(manager: EntityManager, wallet: CreditWallet, type: CreditEntryType, amount: number, movement: Movement): Promise<number> {
        return this.repository.insertEntry(manager, {
            wallet_id: wallet.id, tenant_id: wallet.tenant_id, type, amount, balance_after: wallet.balance, reserved_after: wallet.reserved,
            reason: movement.reason.slice(0, 250), reference: movement.reference, idempotency_key: movement.key, created_by: movement.createdBy,
            used_by_organization_id: movement.usedBy ?? null,
        });
    }
}

let shared: CreditService | null = null;

/** The credit service of the application (the routes, the meter of the AI and the jobs share it). */
export function creditService(): CreditService {
    if (shared === null) shared = new CreditService();
    return shared;
}
