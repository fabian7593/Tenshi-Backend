import { EntityManager } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { PaymentMethod } from "tenshi/entity/PaymentMethod";
import { Payment } from "tenshi/entity/Payment";
import { Subscription } from "tenshi/entity/Subscription";
import { EventContext, PaymentMethodEventPayload } from "tenshi/events/TenshiEvents";
import { systemContext } from "tenshi/events/EventContext";
import { withTransaction } from "tenshi/persistance/Transaction";
import { runAfterCommit } from "tenshi/persistance/TransactionScope";
import { RuleError } from "tenshi/errors/RuleError";
import { fieldError } from "tenshi/errors/FieldErrors";
import { insertLogBackend } from "tenshi/utils/logsUtils";
import { isDuplicateKeyError } from "tenshi/queue/JobRepository";
import { BillingOwner, ownerOfPaid } from "tenshi/billing/BillingOwner";
import { PendingEvents } from "tenshi/billing/BillingEvents";
import { SubscriptionRepository } from "tenshi/billing/SubscriptionRepository";
import { renewsAutomatically } from "tenshi/billing/RetrySchedule";
import { PaymentError } from "tenshi/payments/PaymentErrors";
import { PaymentProviderFactory } from "tenshi/payments/PaymentProviderFactory";
import { PaymentMethodRepository } from "tenshi/payments/PaymentMethodRepository";
import { requestHash, requireIdempotencyKey } from "tenshi/payments/PaymentService";
import { methodReturnUrlOf } from "tenshi/payments/ReturnUrls";
import { NextAction, PaymentCustomer, PaymentMethodSummary, SavedAtProvider, SavedMethodDetails } from "tenshi/payments/PaymentTypes";
import { IPaymentProvider } from "tenshi/payments/providers/IPaymentProvider";

/*
    2.1x. The saved payment methods of a payer (GET/POST/PATCH/DELETE /me/payment_methods): one "principal" (what the renewals charge), one
    "backup" (tried once when the principal is declined), and plain saved ones.

        list(owner)                                  the methods, the providers that can save one now, and whether the plan renews by itself
        start(owner, customer, provider, key, ...)   a pending row and the next action of the provider (nothing is saved nor charged yet)
        confirm(owner, id, params, customer, ...)    reads the method at the provider: brand, last 4, expiry, wallet; the first one is the principal
        setRole(owner, id, role, ...)                principal (the old one becomes plain), backup (never the principal), or none
        remove(owner, id, ...)                       the row is kept with removed_at; the provider forgets the card after the commit
        releaseCardsOf(owner, people, ...)           the company changed hands: the cards those people saved are taken out (see PayerChange.ts)
        registerFromCheckout(payment, ref, ...)      a checkout that saved a card (Tilopay, the fake one): it becomes the principal
        registerSavedAtProvider(owner, ...)          a card the provider keeps for a subscription (Stripe): the principal only when none
        backupFor(subscription)                      the backup a renewal may try once (same provider, not expired)

    The principal and the subscription stay together: a principal of the provider that Tenshi charges (Tilopay, the fake one) is the
    payment_method_ref of the current subscription of that provider; with Stripe, its subscription's default_payment_method is updated
    after the commit. Nothing here ever holds a card number: only what the provider answers (a ref, the brand, the last 4, the expiry).
    Every add, removal and change of role is an event of the audit (payment_method.added / removed / role_changed).
*/

export type PaymentMethodErrorCode = "not_found" | "invalid_request" | "principal_in_use" | "last_method_in_use" | "is_principal" | "pending" | "setup_failed";

/** Why a change of the saved methods was refused (see PaymentErrorRules.ts for the statuses and data.reason). */
export class PaymentMethodError extends RuleError<PaymentMethodErrorCode> {}

export type PaymentMethodRole = "principal" | "backup";

/** What releaseCardsOf took out of a company, and the principal it has now. */
export interface ReleasedCards {
    /** The saved cards that left */
    gone: PaymentMethod[];
    /** The refs of the ones that stay */
    kept: string[];
    /** The principal that left, or null */
    principalLeft: PaymentMethod | null;
    /** The principal now: one that stayed, or a card of the new owner; null: none */
    principal: PaymentMethod | null;
    events: PendingEvents;
}

/** A card that expires within these days is "expires_soon". */
export const EXPIRES_SOON_DAYS = 30;

/** What GET /me/payment_methods answers for one method. */
export interface PaymentMethodView {
    id: number;
    provider: string;
    type: "card" | "wallet";
    brand: string | null;
    last4: string | null;
    exp_month: number | null;
    exp_year: number | null;
    wallet: "apple_pay" | "google_pay" | null;
    role: PaymentMethodRole | null;
    expired: boolean;
    expires_soon: boolean;
    created_date: string | null;
}

/** What GET /me/payment_methods answers. */
export interface PaymentMethodList {
    methods: PaymentMethodView[];
    /** The providers that can save a method now (on, configured, and able to save one without charging) */
    providers: string[];
    /** The current plan is charged without the person (its provider renews it, or Tenshi charges the principal) */
    renews_automatically: boolean;
    /** The provider of that renewal, or null */
    renewal_provider: string | null;
}

/** The first moment the card no longer works (the first day of the month after its expiry), or null without an expiry. */
function expiryEnd(method: Pick<PaymentMethod, "exp_month" | "exp_year">): number | null {
    const month = Number(method.exp_month);
    const year = Number(method.exp_year);
    if (!Number.isInteger(month) || !Number.isInteger(year) || month < 1 || month > 12 || year < 2000) return null;
    return Date.UTC(year, month, 1);
}

/** Whether the card has expired at [now] (a card works until the last day of its expiry month). */
export function isExpired(method: Pick<PaymentMethod, "exp_month" | "exp_year">, now: Date = new Date()): boolean {
    const end = expiryEnd(method);
    return end !== null && now.getTime() >= end;
}

/** Whether the card expires within EXPIRES_SOON_DAYS days (and has not expired yet). */
export function expiresSoon(method: Pick<PaymentMethod, "exp_month" | "exp_year">, now: Date = new Date()): boolean {
    const end = expiryEnd(method);
    return end !== null && now.getTime() < end && end - now.getTime() <= EXPIRES_SOON_DAYS * 86_400_000;
}

/** One method as the API shows it (never the ref of the provider). */
export function methodView(method: PaymentMethod, now: Date = new Date()): PaymentMethodView {
    return {
        id: Number(method.id), provider: method.provider, type: method.type === "wallet" ? "wallet" : "card",
        brand: method.brand ?? null, last4: method.last4 ?? null,
        exp_month: method.exp_month === null || method.exp_month === undefined ? null : Number(method.exp_month),
        exp_year: method.exp_year === null || method.exp_year === undefined ? null : Number(method.exp_year),
        wallet: method.wallet ?? null, role: method.role ?? null,
        expired: isExpired(method, now), expires_soon: expiresSoon(method, now),
        created_date: method.created_date ? new Date(method.created_date).toISOString() : null,
    };
}

/** The adapter of [name] when it can save a method without charging (startSetup and confirmSetup), else null. */
function setupProvider(name: string): IPaymentProvider | null {
    try {
        const provider = PaymentProviderFactory.forName(name);
        return typeof provider.startSetup === "function" && typeof provider.confirmSetup === "function" ? provider : null;
    } catch {
        return null;
    }
}

/** The providers that can save a method now: on, configured, and with startSetup (Stripe, Tilopay, the fake one). */
export function setupProviders(): string[] {
    const providers = ConfigManager.getInstance().getConfig().PAYMENTS?.PROVIDERS ?? {};
    return Object.keys(providers).map(name => name.toLowerCase()).filter(name => setupProvider(name) !== null).sort();
}

/** The provider that charges the next period of [subscription] by itself, or null (no plan, paid by hand, or it ends at the period). */
export function renewalProviderOf(subscription: Subscription | null): string | null {
    if (subscription === null || subscription.cancel_at_period_end || subscription.paused_at || !subscription.provider) return null;
    if (subscription.status !== "active" && subscription.status !== "trialing" && subscription.status !== "past_due") return null;
    return renewsAutomatically(subscription, name => PaymentProviderFactory.canChargeRecurring(name)) ? subscription.provider : null;
}

/** The summary the receipts and the notices keep of a method (brand, last 4, type). */
export function summaryOf(method: Pick<PaymentMethod, "brand" | "last4" | "type">): PaymentMethodSummary {
    return { brand: method.brand ?? null, last4: method.last4 ?? null, type: method.type === "wallet" ? "wallet" : "card" };
}

/** Logs a failure of the provider that must not undo what was already saved here. */
async function logProviderProblem(where: string, message: string): Promise<void> {
    await insertLogBackend(where, "PaymentMethodService", message, 502, "ERROR", null, null).catch(() => undefined);
}

export class PaymentMethodService {
    constructor(readonly methods: PaymentMethodRepository = new PaymentMethodRepository(),
                private readonly subscriptions: SubscriptionRepository = new SubscriptionRepository()) {}

    /** The payload of an event of [method]. */
    private eventOf(method: PaymentMethod, owner: BillingOwner, context: EventContext): PaymentMethodEventPayload {
        return {
            paymentMethodId: Number(method.id), ownerId: owner.ownerId, organizationId: owner.tenantId, userId: owner.userId, provider: method.provider,
            type: method.type === "wallet" ? "wallet" : "card", brand: method.brand ?? null, last4: method.last4 ?? null, wallet: method.wallet ?? null,
            role: method.role ?? null, context,
        };
    }

    /** GET /me/payment_methods */
    async list(owner: BillingOwner, now: Date = new Date()): Promise<PaymentMethodList> {
        const rows = await this.describeMissing(await this.methods.activeOf(owner.ownerId));
        const renewal = renewalProviderOf(await this.subscriptions.currentOf(owner.ownerId));
        return { methods: rows.map(row => methodView(row, now)), providers: setupProviders(), renews_automatically: renewal !== null, renewal_provider: renewal };
    }

    /**
     * A method saved with its ref only (the card of a checkout before 2.1x, or of a provider that told nothing then) is read once at
     * its provider, and its card is kept: the screen shows "Visa •••• 4242", never a blank row. A provider that cannot read it, or does
     * not answer, leaves it as it is (the screen calls it "Saved card"); the next list asks again.
     */
    private async describeMissing(rows: PaymentMethod[]): Promise<PaymentMethod[]> {
        return Promise.all(rows.map(async (row) => {
            if (row.brand || row.last4 || !row.provider_ref) return row;
            try {
                const provider = PaymentProviderFactory.forName(row.provider);
                if (typeof provider.describeSavedMethod !== "function") return row;
                const details = await provider.describeSavedMethod(row.provider_ref);
                if (details === null) return row;
                const card = { type: details.type, brand: details.brand, last4: details.last4, wallet: details.wallet,
                               exp_month: row.exp_month ?? details.expMonth, exp_year: row.exp_year ?? details.expYear };
                // Only the card: a role that changed meanwhile stays as it is
                await this.methods.describe(Number(row.id), card);
                return Object.assign(row, card);
            } catch (error) {
                await logProviderProblem("describeSavedMethod", `${row.provider}: ${error instanceof Error ? error.message : String(error)}`);
                return row;
            }
        }));
    }

    /**
     * POST /me/payment_methods { provider }: a pending row and what the front end does next (Stripe: the client_secret of a SetupIntent for the
     * Payment Element; Tilopay: its page that saves the card; the fake one: back to the return address). The same Idempotency-Key answers the
     * same row again; with another provider it is refused (422). [returnDomain] is the custom domain of the company, already checked.
     */
    async start(owner: BillingOwner, customer: PaymentCustomer, providerName: unknown, idempotencyKey: string | null | undefined,
                returnDomain: string | null, context: EventContext = systemContext()): Promise<{ method: PaymentMethod; nextAction: NextAction }> {
        const name = typeof providerName === "string" ? providerName.trim().toLowerCase() : "";
        if (name === "") throw new PaymentMethodError("invalid_request", "Send provider: one of the providers of GET /me/payment_methods").withFields(fieldError("provider", "required"));
        // A provider that is off or unknown is a 404, like every route of the payments
        PaymentProviderFactory.forName(name);
        const provider = setupProvider(name);
        if (provider === null) {
            throw new PaymentMethodError("invalid_request", `${name} cannot save a payment method: use one of the providers of GET /me/payment_methods`)
                .withFields(fieldError("provider", "invalid"));
        }
        const key = `${owner.userId}:${requireIdempotencyKey(idempotencyKey)}`;
        const hash = requestHash({ userId: owner.userId, ownerId: owner.ownerId, provider: name });
        const again = async (): Promise<{ method: PaymentMethod; nextAction: NextAction } | null> => {
            const existing = await this.methods.findByKey(key);
            if (!existing) return null;
            if (existing.request_hash && existing.request_hash !== hash) {
                throw new PaymentError("idempotency_key_reused", "This Idempotency-Key was already used with a different request");
            }
            return { method: existing, nextAction: this.storedNextAction(existing) };
        };
        const first = await again();
        if (first) return first;

        let method: PaymentMethod;
        try {
            method = await this.methods.saveMethod({
                owner_id: owner.ownerId, organization_id: owner.tenantId, user_id: owner.userId, provider: name, status: "pending",
                idempotency_key: key, request_hash: hash,
            });
        } catch (error) {
            // Two requests with the same key at the same moment: the second one gets the first row
            const raced = isDuplicateKeyError(error) ? await again() : null;
            if (raced) return raced;
            throw error;
        }
        const subscription = await this.subscriptions.currentOf(owner.ownerId);
        try {
            const started = await provider.startSetup!({
                methodId: method.id, idempotencyKey: `payment_method:${method.id}`, customer,
                providerCustomerRef: await this.methods.customerRefOf(owner.ownerId, name),
                providerSubscriptionId: subscription?.provider === name ? subscription.provider_subscription_id ?? null : null,
                returnUrl: methodReturnUrlOf(returnDomain, method.id),
            });
            method.setup_ref = started.setupRef;
            method.provider_customer_ref = started.providerCustomerRef;
            method.next_action = JSON.stringify(started.nextAction);
            method = await this.methods.saveMethod(method);
            return { method, nextAction: started.nextAction };
        } catch (error) {
            // Nothing was saved at the provider: the row is closed (kept for the history) and the error goes up
            method.removed_at = new Date();
            await this.methods.saveMethod(method).catch(() => undefined);
            throw error;
        }
    }

    /** The next action kept with a pending row; none once it is saved or removed. */
    private storedNextAction(method: PaymentMethod): NextAction {
        if (method.status !== "pending" || method.removed_at || !method.next_action) return { type: "none" };
        try {
            return JSON.parse(method.next_action);
        } catch {
            return { type: "none" };
        }
    }

    /**
     * POST /me/payment_methods/:id/confirm { return? }: reads the method at the provider. Saved: the brand, the last 4, the expiry and the wallet
     * are kept and the first method of the owner becomes the principal. It can be called again: an active row answers itself. 409 "pending"
     * while the person has not finished at the provider; 409 "setup_failed" when the provider refused it (the row is closed: start again).
     */
    async confirm(owner: BillingOwner, id: number, params: Record<string, string>, customer: PaymentCustomer,
                  context: EventContext = systemContext()): Promise<PaymentMethod> {
        const found = await this.methods.findOf(owner.ownerId, id);
        if (!found) throw new PaymentMethodError("not_found", "The payment method does not exist");
        if (found.status === "active") return found;
        const provider = setupProvider(found.provider);
        if (provider === null) throw new PaymentMethodError("invalid_request", `${found.provider} cannot save a payment method now`);
        const result = await provider.confirmSetup!({ setupRef: found.setup_ref, providerCustomerRef: found.provider_customer_ref, customer, params });
        if (result.status === "pending") {
            throw new PaymentMethodError("pending", "The payment method is still being added at the provider: finish there, then confirm again");
        }
        if (result.status === "failed") {
            await this.methods.saveMethod({ ...found, removed_at: new Date(), next_action: null });
            throw new PaymentMethodError("setup_failed", `The provider did not save the payment method (${result.reason}): add it again`);
        }
        const events = new PendingEvents();
        let becamePrincipal = false;
        const saved = await withTransaction(async (manager) => {
            becamePrincipal = false;
            const row = await this.methods.findOf(owner.ownerId, id, manager);
            if (!row) throw new PaymentMethodError("not_found", "The payment method does not exist");
            // Confirmed by another request meanwhile: that answer stands
            if (row.status === "active") return row;
            const active = await this.methods.activeOf(owner.ownerId, manager);
            const same = active.find(item => item.provider === row.provider && item.provider_ref === result.paymentMethodRef);
            if (same) {
                // The provider answered a method this owner already has: the pending row closes, the saved one stays as it is
                await this.methods.saveMethod({ ...row, removed_at: new Date(), next_action: null }, manager);
                return same;
            }
            const details: SavedMethodDetails = result.details;
            becamePrincipal = !active.some(item => item.role === "principal");
            const method = await this.methods.saveMethod({
                ...row, status: "active", provider_ref: result.paymentMethodRef, provider_customer_ref: result.providerCustomerRef ?? row.provider_customer_ref,
                type: details.type, brand: details.brand, last4: details.last4, exp_month: details.expMonth, exp_year: details.expYear, wallet: details.wallet,
                role: becamePrincipal ? "principal" : null, next_action: null,
            }, manager);
            events.add("payment_method.added", { ...this.eventOf(method, owner, context), via: "setup" });
            if (becamePrincipal) await this.followPrincipal(owner, method, manager);
            return method;
        });
        await events.publish();
        if (becamePrincipal) await this.afterCommit(() => this.followPrincipalAtProvider(owner, saved));
        return saved;
    }

    /**
     * PATCH /me/payment_methods/:id { role }: "principal" (the old principal becomes plain; a backup that becomes principal leaves the backup
     * free), "backup" (never the principal: 409 is_principal), or null (the principal only when its plan does not renew by itself with it).
     */
    async setRole(owner: BillingOwner, id: number, role: unknown, context: EventContext = systemContext()): Promise<PaymentMethodList> {
        if (role !== null && role !== "principal" && role !== "backup") {
            throw new PaymentMethodError("invalid_request", "role is \"principal\", \"backup\" or null").withFields(fieldError("role", "invalid"));
        }
        const events = new PendingEvents();
        let newPrincipal: PaymentMethod | null = null;
        await withTransaction(async (manager) => {
            newPrincipal = null;
            const active = await this.methods.activeOf(owner.ownerId, manager);
            const target = active.find(item => Number(item.id) === id);
            if (!target) throw new PaymentMethodError("not_found", "The payment method does not exist");
            if (target.role === role) return;
            const change = async (method: PaymentMethod, to: PaymentMethodRole | null) => {
                const from = method.role ?? null;
                method.role = to;
                await this.methods.saveMethod(method, manager);
                events.add("payment_method.role_changed", { ...this.eventOf(method, owner, context), from, to });
            };
            if (role === "principal") {
                const old = active.find(item => item.role === "principal");
                if (old) await change(old, null);
                await change(target, "principal");
                newPrincipal = target;
                await this.followPrincipal(owner, target, manager);
                return;
            }
            if (role === "backup") {
                if (target.role === "principal") {
                    throw new PaymentMethodError("is_principal", "The principal cannot be the backup too: choose another principal first");
                }
                const old = active.find(item => item.role === "backup");
                if (old) await change(old, null);
                await change(target, "backup");
                return;
            }
            if (target.role === "principal") await this.assertPrincipalFree(owner, target, active, manager);
            await change(target, null);
        });
        await events.publish();
        const chosen: PaymentMethod | null = newPrincipal;
        if (chosen) await this.afterCommit(() => this.followPrincipalAtProvider(owner, chosen));
        return this.list(owner);
    }

    /**
     * DELETE /me/payment_methods/:id: a plain method or the backup always; the principal only when the plan does not renew by itself with its
     * provider (409 principal_in_use when another method could be the principal, last_method_in_use when it is the only one). The row stays
     * with removed_at; the provider forgets the card after the commit (when no other row holds the same ref).
     */
    async remove(owner: BillingOwner, id: number, context: EventContext = systemContext()): Promise<PaymentMethodList> {
        const events = new PendingEvents();
        let forget: PaymentMethod | null = null;
        await withTransaction(async (manager) => {
            forget = null;
            const target = await this.methods.findOf(owner.ownerId, id, manager);
            if (!target) throw new PaymentMethodError("not_found", "The payment method does not exist");
            const active = await this.methods.activeOf(owner.ownerId, manager);
            if (target.role === "principal") await this.assertPrincipalFree(owner, target, active, manager);
            const wasActive = target.status === "active";
            const removed = await this.methods.saveMethod({ ...target, role: null, removed_at: new Date(), next_action: null }, manager);
            if (!wasActive) return;
            events.add("payment_method.removed", { ...this.eventOf(target, owner, context), role: target.role ?? null });
            // The subscription stops pointing at a card that is gone (it renews by hand from now on)
            const subscription = await this.subscriptions.currentOf(owner.ownerId, manager);
            if (subscription && subscription.provider === target.provider && subscription.payment_method_ref && subscription.payment_method_ref === target.provider_ref) {
                await manager.query("UPDATE subscriptions SET payment_method_ref = NULL WHERE id = ?", [subscription.id]);
            }
            if (removed.provider_ref && !(await this.methods.refInUse(removed.provider, removed.provider_ref, removed.id, manager))) forget = removed;
        });
        await events.publish();
        const gone: PaymentMethod | null = forget;
        if (gone) await this.afterCommit(() => this.forgetAtProvider(gone));
        return this.list(owner);
    }

    /**
     * The company of [owner] changed hands ([owner].userId is its new owner): the cards that [people] saved are taken out, and their providers
     * forget them after the commit. Nothing is refused, not even for the one that pays the renewals (remove() refuses it): who calls it looks
     * after the subscription. When the principal left, a card the new owner had already saved here is the principal; the cards of other people
     * keep their role. What was being saved is closed too, so no card of theirs arrives later. The customer the provider knows them by is not
     * used for the next card of the company.
     */
    async releaseCardsOf(owner: BillingOwner, people: string[], manager: EntityManager, context: EventContext = systemContext()): Promise<ReleasedCards> {
        const released: ReleasedCards = { gone: [], kept: [], principalLeft: null, principal: null, events: new PendingEvents() };
        const staying: PaymentMethod[] = [];
        for (const row of await this.methods.notRemovedOf(owner.ownerId, manager)) {
            if (!people.includes(String(row.user_id))) {
                if (row.status === "active") staying.push(row);
                continue;
            }
            await this.methods.saveMethod({ ...row, role: null, removed_at: new Date(), next_action: null, provider_customer_ref: null }, manager);
            if (row.status !== "active") continue;
            released.gone.push(row);
            if (row.role === "principal") released.principalLeft = row;
            released.events.add("payment_method.removed", { ...this.eventOf(row, owner, context), role: row.role ?? null, reason: "owner_changed" });
        }
        released.kept = staying.map(row => row.provider_ref).filter((ref): ref is string => Boolean(ref));
        released.principal = staying.find(row => row.role === "principal") ?? null;
        if (released.principalLeft !== null) {
            const own = staying.find(row => String(row.user_id) === owner.userId && row.provider_ref && !isExpired(row)) ?? null;
            if (own !== null) {
                const from = own.role ?? null;
                own.role = "principal";
                released.principal = await this.methods.saveMethod(own, manager);
                released.events.add("payment_method.role_changed", { ...this.eventOf(own, owner, context), from, to: "principal" });
            }
        }
        for (const card of released.gone) {
            if (card.provider_ref && !(await this.methods.refInUse(card.provider, card.provider_ref, card.id, manager))) {
                await this.afterCommit(() => this.forgetAtProvider(card));
            }
        }
        return released;
    }

    /** The principal may stop being one only when the plan does not renew by itself with its provider. */
    private async assertPrincipalFree(owner: BillingOwner, principal: PaymentMethod, active: PaymentMethod[], manager: EntityManager): Promise<void> {
        const renewal = renewalProviderOf(await this.subscriptions.currentOf(owner.ownerId, manager));
        if (renewal === null || renewal !== principal.provider) return;
        if (active.some(item => Number(item.id) !== Number(principal.id))) {
            throw new PaymentMethodError("principal_in_use", "This method pays the renewals of the plan: choose another principal first");
        }
        throw new PaymentMethodError("last_method_in_use", "This is the only method and it pays the renewals of the plan: add another one or cancel the renewal");
    }

    /**
     * The current subscription charges the new principal: a provider that Tenshi charges (Tilopay, the fake one) gets it as payment_method_ref
     * when the subscription is of that provider and the provider does not renew it by itself. Stripe is told after the commit.
     */
    private async followPrincipal(owner: BillingOwner, principal: PaymentMethod, manager: EntityManager): Promise<void> {
        if (!principal.provider_ref) return;
        const subscription = await this.subscriptions.currentOf(owner.ownerId, manager);
        if (!subscription || subscription.provider !== principal.provider || subscription.provider_subscription_id) return;
        if (!PaymentProviderFactory.canChargeRecurring(principal.provider) || subscription.payment_method_ref === principal.provider_ref) return;
        await manager.query("UPDATE subscriptions SET payment_method_ref = ? WHERE id = ?", [principal.provider_ref, subscription.id]);
    }

    /** Stripe: the subscription it renews charges the new principal from its next invoice (default_payment_method). A failure is logged. */
    private async followPrincipalAtProvider(owner: BillingOwner, principal: PaymentMethod): Promise<void> {
        if (!principal.provider_ref) return;
        const subscription = await this.subscriptions.currentOf(owner.ownerId);
        if (!subscription?.provider_subscription_id || subscription.provider !== principal.provider) return;
        try {
            const provider = PaymentProviderFactory.forName(principal.provider);
            if (provider.setDefaultPaymentMethod) await provider.setDefaultPaymentMethod(subscription.provider_subscription_id, principal.provider_ref);
        } catch (error) {
            await logProviderProblem("followPrincipalAtProvider",
                `${principal.provider} did not take the new principal method ${principal.id} for subscription ${subscription.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** The provider forgets a removed card (best effort: a failure is logged). */
    private async forgetAtProvider(method: PaymentMethod): Promise<void> {
        if (!method.provider_ref) return;
        try {
            const provider = PaymentProviderFactory.forName(method.provider);
            if (provider.removePaymentMethod) await provider.removePaymentMethod(method.provider_ref);
        } catch (error) {
            await logProviderProblem("forgetAtProvider", `${method.provider} did not remove the payment method ${method.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /** Runs [work] after the commit of the transaction around this call, or now (awaited) when there is none; it never throws. */
    private async afterCommit(work: () => Promise<void>): Promise<void> {
        const safe = () => work().catch(() => undefined);
        if (!runAfterCommit(safe)) await safe();
    }

    /**
     * A checkout (purpose subscription, change or trial_setup) that saved a card (Tilopay, the fake one): the card is a saved method and the
     * principal of its owner, in the same transaction as the payment. A card the owner already has only becomes the principal.
     */
    async registerFromCheckout(payment: Payment, ref: string, summary: PaymentMethodSummary | null, manager: EntityManager,
                               context: EventContext = systemContext()): Promise<PendingEvents> {
        const events = new PendingEvents();
        const owner = ownerOfPaid(payment);
        const active = await this.methods.activeOf(owner.ownerId, manager);
        let method = active.find(item => item.provider === payment.provider && item.provider_ref === ref) ?? null;
        if (method?.role === "principal") return events;
        const old = active.find(item => item.role === "principal");
        if (old) {
            old.role = null;
            await this.methods.saveMethod(old, manager);
            events.add("payment_method.role_changed", { ...this.eventOf(old, owner, context), from: "principal", to: null });
        }
        if (method) {
            const from = method.role ?? null;
            method.role = "principal";
            method = await this.methods.saveMethod(method, manager);
            events.add("payment_method.role_changed", { ...this.eventOf(method, owner, context), from, to: "principal" });
            return events;
        }
        method = await this.methods.saveMethod({
            owner_id: owner.ownerId, organization_id: owner.tenantId, user_id: owner.userId, provider: payment.provider, provider_ref: ref, status: "active",
            type: summary?.type === "wallet" ? "wallet" : "card", brand: summary?.brand ?? null, last4: summary?.last4 ?? null, role: "principal",
        }, manager);
        events.add("payment_method.added", { ...this.eventOf(method, owner, context), via: "checkout" });
        return events;
    }

    /**
     * 2.1x. A card the provider keeps and charges (Stripe: the default_payment_method of the subscription a checkout opened, the card of an
     * invoice it renewed with) becomes a saved method of [owner], in the transaction of the payment: the principal only when the owner has
     * none. A card the owner already has (same provider and ref) is left as it is: never twice.
     */
    async registerSavedAtProvider(owner: BillingOwner, provider: string, saved: SavedAtProvider, manager: EntityManager,
                                  context: EventContext = systemContext()): Promise<PendingEvents> {
        const events = new PendingEvents();
        if (!saved.ref) return events;
        // Locks the methods of the owner: two events of the same card at the same moment save it once
        const active = await this.methods.activeOf(owner.ownerId, manager);
        if (active.some(item => item.provider === provider && item.provider_ref === saved.ref)) return events;
        const { details } = saved;
        const method = await this.methods.saveMethod({
            owner_id: owner.ownerId, organization_id: owner.tenantId, user_id: owner.userId, provider, provider_ref: saved.ref,
            provider_customer_ref: saved.customerRef, status: "active", type: details.type, brand: details.brand, last4: details.last4,
            exp_month: details.expMonth, exp_year: details.expYear, wallet: details.wallet,
            role: active.some(item => item.role === "principal") ? null : "principal",
        }, manager);
        events.add("payment_method.added", { ...this.eventOf(method, owner, context), via: "checkout" });
        return events;
    }

    /** The backup a renewal of [subscription] may try once: of the same provider, saved, not expired and not the card that was declined. */
    async backupFor(subscription: Subscription, now: Date = new Date()): Promise<PaymentMethod | null> {
        if (!subscription.provider) return null;
        const owner = subscription.current_owner ?? subscription.tenant_id ?? subscription.user_id;
        const backup = (await this.methods.activeOf(owner)).find(item => item.role === "backup") ?? null;
        if (!backup?.provider_ref || backup.provider !== subscription.provider || isExpired(backup, now)) return null;
        if (backup.provider_ref === subscription.payment_method_ref) return null;
        return backup;
    }

    /**
     * 2.1x Stripe: what an invoice the provider could not charge needs to try the backup: the subscription it renews, its backup and its
     * principal. null when there is no subscription or no backup to try.
     */
    async backupOfProviderSubscription(provider: string, providerSubscriptionId: string): Promise<{ subscription: Subscription; backup: PaymentMethod; principal: PaymentMethod | null } | null> {
        const subscription = await this.subscriptions.findByProvider(provider, providerSubscriptionId);
        if (!subscription || !subscription.current_owner) return null;
        const backup = await this.backupFor(subscription);
        return backup ? { subscription, backup, principal: await this.principalOf(subscription.current_owner) } : null;
    }

    /** The principal of [ownerId], or null. */
    async principalOf(ownerId: string): Promise<PaymentMethod | null> {
        return (await this.methods.activeOf(ownerId)).find(item => item.role === "principal") ?? null;
    }
}
