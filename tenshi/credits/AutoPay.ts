import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { withTransaction } from "tenshi/persistance/Transaction";
import { Database } from "tenshi/persistance/TypeORMConnection";
import { runWithTenant, withoutTenant } from "tenshi/tenancy/TenantContext";
import { AutoPayMode, CreditAutoPay } from "tenshi/entity/CreditAutoPay";
import { CreditPack } from "tenshi/entity/CreditPack";
import { CreditWallet } from "tenshi/entity/CreditRecords";
import { PaymentMethod } from "tenshi/entity/PaymentMethod";
import { Payment } from "tenshi/entity/Payment";
import { CreditError } from "tenshi/credits/CreditErrors";
import { CreditOwner } from "tenshi/credits/CreditOwner";
import { CreditRepository } from "tenshi/credits/CreditRepository";
import { AutoPayHooks, setAutoPayHooks } from "tenshi/credits/CreditService";
import { CREDIT_PACK_PURPOSE } from "tenshi/credits/CreditPurchases";
import { getPlan } from "tenshi/billing/Plans";
import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";
import { paymentServices } from "tenshi/payments";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { registerPaymentPurpose } from "tenshi/payments/PaymentPurposes";
import { parseMetadata } from "tenshi/payments/PaymentMetadata";
import { getMarginService } from "tenshi/ai/margin/MarginService";
import { isModuleActive } from "tenshi/modules/ModuleRegistry";
import { EventBus, eventBus } from "tenshi/events/EventBus";
import { TenshiEventMap } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { insertLogBackend } from "tenshi/utils/logsUtils";

/*
    3.1.3: how a wallet pays its AI by itself, when the credits run out (decision d16). The owner chooses
    one of two (never both: they answer the same need), with a principal card that can be charged by
    itself; a bank transfer or SINPE stay for packs bought by hand.

      top_up    When the available credits go below [threshold] the pack [pack_id] is bought with the card,
                at most [max_per_month] times a month. Prepaid: the platform risks nothing. On by default
                for the platform (CREDITS.AUTO_TOP_UP.ENABLED); each owner turns it on.
      overage   When the credits run out the AI goes on: a reservation is lent what it misses (a lot
                "overage"), up to the limit of the owner and never more than the overage_max of its plan.
                It is charged at the price per credit of [pack_id]: a pack each time the debt reaches its
                credits, and what is left when the month ends. A charge that fails pauses the AI until it
                is paid (402 payment_failed; POST /me/credits/auto-pay/retry). Off by default
                (CREDITS.OVERAGE.ENABLED): the most it can lose is the cost of the limit, shown before.

    Every charge has its own Idempotency-Key (auto-pay:<id>:<n>) and only one is on its way at a time
    (charging_since). What a charge gives or settles happens in the transaction of its payment (the credits
    of a pack: CreditPurchases; the debt of an overage: the purpose credit_overage below), once.
*/

export const OVERAGE_PURPOSE = "credit_overage";
/** An answer of the provider that never came frees the wallet after this */
const CHARGING_MINUTES = 30;
const MAINTENANCE_BATCH = 200;

/** What an owner chooses (PUT /me/credits/auto-pay). */
export interface AutoPayChoice {
    mode: AutoPayMode;
    packId: number;
    threshold: number;
    maxPerMonth: number;
    overageLimit: number;
}

/** What an owner may choose now, and with which card. */
export interface AutoPayOptions {
    topUp: { available: boolean; maxPerMonth: number };
    overage: { available: boolean; planMax: number; usdPerCredit: number };
    card: PaymentMethod | null;
    /** The card can be charged by itself (a provider with recurring charges) */
    chargeable: boolean;
}

export interface AutoPayState {
    setting: CreditAutoPay | null;
    options: AutoPayOptions;
}

/** "2026-12" (UTC). */
export function monthKey(date: Date): string {
    return date.toISOString().slice(0, 7);
}

/** What [owed] credits cost at the price of [pack] (rounded up: never less than their part of the pack). */
export function owedAmount(owed: number, pack: Pick<CreditPack, "price" | "credits">): number {
    if (owed <= 0 || pack.credits <= 0) return 0;
    return Math.ceil(owed * pack.price / pack.credits);
}

/** Whether a charge started at [since] is still on its way at [now]. */
export function isCharging(since: Date | null, now: Date): boolean {
    return since !== null && now.getTime() - new Date(since).getTime() < CHARGING_MINUTES * 60_000;
}

function settings() {
    return ConfigManager.getInstance().getConfig().CREDITS;
}

export class AutoPayService implements AutoPayHooks {

    constructor(private readonly credits: CreditRepository = new CreditRepository(),
                private readonly subscriptions: SubscriptionRepository = new SubscriptionRepository()) {}

    //*************************************** */
    //   What the owner sees and chooses
    //*************************************** */

    /** The choice of [owner] (null = none) and what it may choose. */
    async read(owner: CreditOwner): Promise<AutoPayState> {
        const wallet = await this.credits.findWallet(owner);
        const setting = wallet === null ? null : await this.rowOf(wallet.id);
        return { setting, options: await this.optionsOf(owner) };
    }

    async optionsOf(owner: CreditOwner): Promise<AutoPayOptions> {
        const config = settings();
        const card = isModuleActive("payments") ? await paymentServices().methods.principalOf(owner.id) : null;
        const chargeable = card !== null && !!card.provider_ref && PaymentProviderFactory.canChargeRecurring(card.provider);
        const planMax = await this.planMaxOf(owner.id);
        const usdPerCredit = isModuleActive("ai") ? (await getMarginService().report()).worstUsdPerCredit : 0;
        return {
            topUp: { available: config.AUTO_TOP_UP.ENABLED && isModuleActive("payments"), maxPerMonth: config.AUTO_TOP_UP.MAX_PER_MONTH },
            overage: { available: config.OVERAGE.ENABLED && isModuleActive("payments") && planMax > 0, planMax, usdPerCredit: Number.isFinite(usdPerCredit) ? usdPerCredit : 0 },
            card, chargeable,
        };
    }

    /**
     * [owner] chooses how its wallet pays by itself ([payerId] pays the charges). The rules, the ones the
     * screens and the skills follow: one way at a time; the way must be on for the platform (and the overage
     * in the plan); a principal card that can be charged by itself; a pack on sale; numbers within their range.
     */
    async choose(owner: CreditOwner, payerId: string, choice: AutoPayChoice): Promise<CreditAutoPay> {
        const options = await this.optionsOf(owner);
        if (choice.mode === "top_up" && !options.topUp.available) {
            throw new CreditError("auto_pay_unavailable", "The automatic top-up is off for this platform (CREDITS.AUTO_TOP_UP.ENABLED)");
        }
        if (choice.mode === "overage" && !options.overage.available) {
            throw new CreditError("auto_pay_unavailable", "The overage is not offered: it needs CREDITS.OVERAGE.ENABLED and a plan with credits_overage");
        }
        if (!options.chargeable) {
            throw new CreditError("no_payment_method", "An automatic payment needs a principal card that can be charged by itself (add one in /me/payment_methods); a transfer or SINPE pay packs by hand");
        }
        const pack = await this.packOf(choice.packId);
        if (pack === null || !pack.is_active) throw new CreditError("invalid", "pack_id is not a pack on sale");
        if (choice.mode === "top_up" && (choice.maxPerMonth < 1 || choice.maxPerMonth > options.topUp.maxPerMonth)) {
            throw new CreditError("invalid", `max_per_month goes from 1 to ${options.topUp.maxPerMonth}`);
        }
        if (choice.mode === "top_up" && choice.threshold < 1) throw new CreditError("invalid", "threshold must be at least 1");
        if (choice.mode === "overage" && (choice.overageLimit < 1 || choice.overageLimit > options.overage.planMax)) {
            throw new CreditError("invalid", `overage_limit goes from 1 to ${options.overage.planMax} (the overage_max of the plan)`);
        }
        await this.credits.ensureWallet(owner);
        const wallet = await this.credits.findWallet(owner) as CreditWallet;
        return withTransaction(async (manager) => {
            const row = await this.lockRow(manager, wallet.id) ?? Object.assign(new CreditAutoPay(), {
                wallet_id: wallet.id, tenant_id: wallet.tenant_id, owed: 0, owed_since: null, month: null, charges: 0, charge_seq: 0,
                charging_since: null, paused_at: null, pause_reason: null,
            });
            Object.assign(row, {
                mode: choice.mode, is_active: true, pack_id: pack.id, payer_id: payerId,
                threshold: choice.mode === "top_up" ? choice.threshold : 0,
                max_per_month: choice.mode === "top_up" ? choice.maxPerMonth : 0,
                overage_limit: choice.mode === "overage" ? choice.overageLimit : 0,
            });
            return manager.save(CreditAutoPay, row);
        });
    }

    /** [owner] turns it off (a debt of the overage is still charged when its month ends). false = there was nothing on. */
    async turnOff(owner: CreditOwner): Promise<boolean> {
        const wallet = await this.credits.findWallet(owner);
        if (wallet === null) return false;
        return withTransaction(async (manager) => {
            const row = await this.lockRow(manager, wallet.id);
            if (row === null || !row.is_active) return false;
            row.is_active = false;
            await manager.save(CreditAutoPay, row);
            return true;
        });
    }

    /**
     * The company of [owner] changed hands: the payer of the charges is [to] when it was one of [from]. When the card that paid them left
     * ([cardLeft]) it is turned off: the new owner did not choose it, and their card would pay it. A debt of the overage stays, as in turnOff.
     * Answers whether it was turned off. Inside the transaction [manager].
     */
    async payerLeft(owner: CreditOwner, from: string[], to: string, cardLeft: boolean, manager: EntityManager): Promise<boolean> {
        const wallet = await this.credits.findWallet(owner);
        const row = wallet === null ? null : await this.lockRow(manager, wallet.id);
        if (row === null) return false;
        const theirs = from.includes(String(row.payer_id));
        const stops = cardLeft && row.is_active;
        if (!theirs && !stops) return false;
        if (theirs) row.payer_id = to;
        if (stops) row.is_active = false;
        await manager.save(CreditAutoPay, row);
        return stops;
    }

    /**
     * After a failed charge (paused): charges again now what failed, the whole debt of the overage or the pack
     * of the top-up. Answers the payment; when it succeeds the pause ends (and the AI goes on).
     */
    async retry(owner: CreditOwner): Promise<Payment> {
        const wallet = await this.credits.findWallet(owner);
        const row = wallet === null ? null : await this.rowOf(wallet.id);
        if (wallet === null || row === null || row.paused_at === null) throw new CreditError("not_found", "No automatic payment is waiting for a retry");
        const pack = await this.packOf(row.pack_id);
        if (pack === null) throw new CreditError("invalid", "The pack of the automatic payment does not exist any more: choose another one");
        const charge = row.owed > 0
            ? { purpose: OVERAGE_PURPOSE, amount: owedAmount(row.owed, pack), credits: row.owed }
            : { purpose: CREDIT_PACK_PURPOSE, amount: pack.price, credits: pack.credits };
        const started = await this.charge(wallet, row, pack, charge, new Date(), true);
        if (started === null) throw new CreditError("no_payment_method", "There is no principal card that can be charged by itself: add one in /me/payment_methods");
        if (started.status !== "succeeded") throw new CreditError("payment_failed", `The charge did not succeed (${started.failure_reason ?? started.status})`);
        return started;
    }

    //*************************************** */
    //   The hooks of the credits (CreditService)
    //*************************************** */

    async lend(manager: EntityManager, wallet: CreditWallet, missing: number): Promise<number> {
        const seen = await this.rowOf(wallet.id, manager);
        if (seen === null) return 0;
        // A charge of the overage failed: the AI waits until it is paid
        if (seen.paused_at !== null && seen.owed > 0) {
            throw new CreditError("payment_failed", "The AI is paused: the last charge of the overage failed. Check the card and retry it (POST /me/credits/auto-pay/retry)");
        }
        if (missing <= 0 || seen.mode !== "overage" || !seen.is_active || seen.paused_at !== null || !settings().OVERAGE.ENABLED) return 0;
        const row = await this.lockRow(manager, wallet.id) as CreditAutoPay;
        const limit = Math.min(row.overage_limit, await this.planMaxOf(wallet.owner_id));
        if (row.owed + missing > limit) return 0;
        if (row.owed === 0) row.owed_since = monthKey(new Date());
        row.owed += missing;
        await manager.save(CreditAutoPay, row);
        return missing;
    }

    used(walletId: number): void {
        this.topUpIfLow(walletId, new Date()).catch(error => this.log("topUp", `The top-up of wallet ${walletId} failed: ${String(error?.message ?? error)}`));
    }

    async onEmpty(walletId: number): Promise<{ state: "pays" | "none" | "top_up_full" | "overage_full"; limit: number | null }> {
        const row = await this.rowOf(walletId);
        const nothing = { state: "none" as const, limit: null };
        if (row === null || !row.is_active || row.paused_at !== null) return nothing;
        if (row.mode === "overage") {
            return settings().OVERAGE.ENABLED ? { state: "overage_full", limit: row.overage_limit } : nothing;
        }
        if (!settings().AUTO_TOP_UP.ENABLED) return nothing;
        const full = row.month === monthKey(new Date()) && row.charges >= row.max_per_month;
        return full ? { state: "top_up_full", limit: row.max_per_month } : { state: "pays", limit: null };
    }

    /** The top-up of [walletId] when its available credits are below its threshold. Answers the payment started (null = none). */
    async topUpIfLow(walletId: number, now: Date): Promise<Payment | null> {
        const seen = await this.rowOf(walletId);
        if (seen === null || seen.mode !== "top_up" || !seen.is_active || seen.paused_at !== null || !settings().AUTO_TOP_UP.ENABLED) return null;
        const wallet = await this.walletById(walletId);
        if (wallet === null || wallet.balance - wallet.reserved >= seen.threshold) return null;
        const pack = await this.packOf(seen.pack_id);
        if (pack === null || !pack.is_active) {
            await this.pause(seen.id, "The pack of the automatic top-up is not on sale any more: choose another one");
            return null;
        }
        return this.charge(wallet, seen, pack, { purpose: CREDIT_PACK_PURPOSE, amount: pack.price, credits: pack.credits }, now, false);
    }

    //*************************************** */
    //   The job (tenshi:credits, every 5 minutes)
    //*************************************** */

    /** The top-ups that are due, the tranches of the overage and the debts of a month that ended. Answers how many charges started. */
    async runMaintenance(now: Date = new Date()): Promise<number> {
        return withoutTenant("credits auto-pay", () => this.chargeDue(now));
    }

    private async chargeDue(now: Date): Promise<number> {
        let started = 0;
        const rows: CreditAutoPay[] = await (await Database.getInstance()).getRepository(CreditAutoPay).createQueryBuilder("a")
            .where("a.paused_at IS NULL AND ((a.mode = 'top_up' AND a.is_active = 1) OR a.owed > 0)").orderBy("a.id").limit(MAINTENANCE_BATCH).getMany();
        for (const row of rows) {
            try {
                if (row.mode === "top_up" && row.owed === 0) {
                    if (await this.topUpIfLow(row.wallet_id, now)) started++;
                    continue;
                }
                const pack = await this.packOf(row.pack_id);
                const wallet = await this.walletById(row.wallet_id);
                if (pack === null || wallet === null) continue;
                // A tranche: the debt reached the credits of the pack; or the month of the debt ended
                const tranche = row.owed >= pack.credits;
                const monthEnded = row.owed_since !== null && row.owed_since < monthKey(now);
                if (!tranche && !monthEnded) continue;
                const charge = tranche ? { purpose: OVERAGE_PURPOSE, amount: pack.price, credits: pack.credits }
                    : { purpose: OVERAGE_PURPOSE, amount: owedAmount(row.owed, pack), credits: row.owed };
                if (await this.charge(wallet, row, pack, charge, now, false)) started++;
            } catch (error: any) {
                await this.log("runMaintenance", `The automatic payment ${row.id} failed: ${String(error?.message ?? error)}`);
            }
        }
        return started;
    }

    //*************************************** */
    //   What a payment says (registerAutoPay)
    //*************************************** */

    /** A payment of an automatic payment succeeded: the pause ends; a charge of the overage takes its credits off the debt (once, in its transaction). */
    async paid(payment: Payment, manager: EntityManager | null): Promise<void> {
        const meta = parseMetadata(payment.metadata);
        const id = Number(meta.auto_pay_id ?? 0);
        if (!id) return;
        const run = async (work: EntityManager) => {
            const credits = payment.purpose === OVERAGE_PURPOSE ? Math.max(0, Number(meta.credits ?? 0)) : 0;
            await work.query("UPDATE credit_auto_pay SET owed = IF(owed > ?, owed - ?, 0), owed_since = IF(owed = 0, NULL, owed_since), " +
                             "charging_since = NULL, paused_at = NULL, pause_reason = NULL WHERE id = ?", [credits, credits, id]);
        };
        if (manager !== null) await run(manager);
        else await withTransaction(run);
    }

    /** A payment of an automatic payment failed: it pauses (an overage also pauses the AI) and the payer is told. */
    async failed(payment: Payment, reason: string | null): Promise<void> {
        const meta = parseMetadata(payment.metadata);
        const id = Number(meta.auto_pay_id ?? 0);
        if (!id) return;
        await this.pause(id, `The charge ${payment.id} failed${reason ? `: ${reason}` : ""}`, payment.id);
    }

    //*************************************** */
    //   Inside
    //*************************************** */

    /**
     * Starts one charge with the principal card of the owner, off-session. Only one at a time ([force]: the retry of the
     * owner, who is waiting). null = nothing started (another one is on its way, the month is full, or there is no card).
     */
    private async charge(wallet: CreditWallet, seen: CreditAutoPay, pack: CreditPack, what: { purpose: string; amount: number; credits: number },
                         now: Date, force: boolean): Promise<Payment | null> {
        const card = await paymentServices().methods.principalOf(wallet.owner_id);
        if (card === null || !card.provider_ref || !PaymentProviderFactory.canChargeRecurring(card.provider)) {
            if (!force) await this.pause(seen.id, "There is no principal card that can be charged by itself");
            return null;
        }
        const reserved = await withTransaction(async (manager) => {
            const row = await this.lockRow(manager, wallet.id);
            if (row === null || (!force && (row.paused_at !== null || isCharging(row.charging_since, now)))) return null;
            if (what.purpose === CREDIT_PACK_PURPOSE && !force) {
                const month = monthKey(now);
                if (row.month !== month) Object.assign(row, { month, charges: 0 });
                if (row.charges >= row.max_per_month) return null;
                row.charges += 1;
            }
            row.charge_seq += 1;
            row.charging_since = now;
            await manager.save(CreditAutoPay, row);
            return row;
        });
        if (reserved === null) return null;
        const overage = what.purpose === OVERAGE_PURPOSE;
        try {
            const started = await runWithTenant(wallet.tenant_id, () => paymentServices().payments.startPayment({
                userId: reserved.payer_id, customer: { id: reserved.payer_id, email: null }, amount: what.amount, currency: pack.currency,
                description: overage ? `AI credits used and paid later (${what.credits})` : `${pack.name} (${pack.credits} AI credits, automatic top-up)`,
                provider: card.provider, flow: "direct", purpose: what.purpose as any, organizationId: wallet.tenant_id,
                paymentMethodToken: card.provider_ref, offSession: true, idempotencyKey: `auto-pay:${reserved.id}:${reserved.charge_seq}`,
                metadata: { credit_pack_id: String(pack.id), credits: String(what.credits), auto_pay_id: String(reserved.id), auto_pay: reserved.mode },
                context: systemContext(),
            }));
            const payment = started.payment;
            // Off-session nobody can confirm the card: a payment that asks for it is a failed one
            if (payment.status === "requires_action") await this.pause(reserved.id, "The bank asked the owner to confirm the card: retry the payment", payment.id);
            return payment;
        } catch (error: any) {
            await this.pause(reserved.id, `The charge could not start: ${String(error?.message ?? error)}`);
            return null;
        }
    }

    private async pause(id: number, reason: string, paymentId: number | null = null): Promise<void> {
        const row = await withTransaction(async (manager) => {
            const locked = await manager.findOne(CreditAutoPay, { where: { id }, lock: { mode: "pessimistic_write" } });
            if (locked === null) return null;
            Object.assign(locked, { paused_at: new Date(), pause_reason: reason.slice(0, 255), charging_since: null });
            return manager.save(CreditAutoPay, locked);
        });
        if (row === null) return;
        const wallet = await this.walletById(row.wallet_id);
        await eventBus.publish("credits.auto_pay_failed", {
            autoPayId: row.id, walletId: row.wallet_id, ownerType: wallet?.owner_type ?? "user", ownerId: wallet?.owner_id ?? row.payer_id,
            organizationId: row.tenant_id, payerId: row.payer_id, mode: row.mode, owed: row.owed, reason: row.pause_reason ?? reason, paymentId,
            context: systemContext(),
        });
    }

    /** The overage_max of the plan the owner has now (0 = none). */
    private async planMaxOf(ownerId: string): Promise<number> {
        if (!isModuleActive("billing")) return 0;
        const current = await withoutTenant("credits overage plan", () => this.subscriptions.currentOf(ownerId));
        const plan = current === null ? null : await getPlan(current.plan_code);
        return Number(plan?.creditsOverage?.ai ?? 0);
    }

    private async rowOf(walletId: number, manager?: EntityManager): Promise<CreditAutoPay | null> {
        const work = manager ?? (await Database.getInstance()).manager;
        return work.findOne(CreditAutoPay, { where: { wallet_id: walletId } });
    }

    private lockRow(manager: EntityManager, walletId: number): Promise<CreditAutoPay | null> {
        return manager.findOne(CreditAutoPay, { where: { wallet_id: walletId }, lock: { mode: "pessimistic_write" } });
    }

    private async walletById(id: number): Promise<CreditWallet | null> {
        return (await Database.getInstance()).manager.findOne(CreditWallet, { where: { id } });
    }

    private async packOf(id: number): Promise<CreditPack | null> {
        return (await Database.getInstance()).manager.findOne(CreditPack, { where: { id, is_deleted: false } });
    }

    private async log(where: string, text: string): Promise<void> {
        await insertLogBackend(where, "AutoPay", text, 500, "ERROR", null, null).catch(() => undefined);
    }
}

let shared: AutoPayService | null = null;

export function autoPayService(): AutoPayService {
    if (shared === null) shared = new AutoPayService();
    return shared;
}

/**
 * Turns the automatic payments on (CreditsModule.onLoad): the hooks of the credits, the purpose of the
 * overage charges, and what the payments of a top-up or an overage say when they end.
 */
export function registerAutoPay(bus: Pick<EventBus<TenshiEventMap>, "on"> = eventBus, service: AutoPayService = autoPayService()): void {
    setAutoPayHooks(service);
    registerPaymentPurpose(OVERAGE_PURPOSE, {
        succeeded: (payment, manager) => service.paid(payment, manager),
        // The credits of an overage were already used: a refund gives back money, nothing else
        refunded: async () => undefined,
    });
    const paymentOf = async (id: number) => (await Database.getInstance()).manager.findOne(Payment, { where: { id } });
    bus.on("payment.succeeded", async (event) => {
        if (event.purpose !== CREDIT_PACK_PURPOSE) return;
        const payment = await paymentOf(event.paymentId);
        if (payment !== null) await service.paid(payment, null);
    }, { name: "credits:auto-pay-paid" });
    bus.on("payment.failed", async (event) => {
        if (event.purpose !== CREDIT_PACK_PURPOSE && event.purpose !== OVERAGE_PURPOSE) return;
        const payment = await paymentOf(event.paymentId);
        if (payment !== null) await withoutTenant("credits auto-pay", () => service.failed(payment, event.reason));
    }, { name: "credits:auto-pay-failed" });
}
