import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { systemContext } from "@TenshiJS/events/EventContext";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { RoleActor } from "@TenshiJS/rbac/RoleGuard";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { Organization } from "@TenshiJS/entity/Organization";
import { Subscription } from "@TenshiJS/entity/Subscription";
import { SubscriptionService } from "@TenshiJS/billing/SubscriptionService";
import { PendingEvents } from "@TenshiJS/billing/BillingEvents";
import { ClosingPlan, ClosingReason, closingPlanOf } from "@TenshiJS/billing/ClosingPlan";
import { getPrice } from "@TenshiJS/billing/Plans";
import { creditService } from "@TenshiJS/credits/CreditService";
import { organizationOwner } from "@TenshiJS/credits/CreditOwner";
import { endAgencyTeamSessions } from "@TenshiJS/builtin/organization/services/AgencySessions";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { OrganizationRepository, OrganizationSupportVisitRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { forgetOrganizationStatus } from "@TenshiJS/tenancy/PlatformGuard";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    B7, closing an organization (the rule of the owner of the product):

      with a period paid ahead   the closing is SCHEDULED for the last paid day: the recurring charges stop now (the subscription is
                                 set to end at the end of its period), everyone keeps working until that day, the owner can undo
                                 it, and the job tenshi:organization-closings closes it that day. The members are told.
      nothing paid ahead         trial, free plan, past_due, a period already over, lifetime: it closes at once
      prepaid                    it is paid until its last period ends: it closes then (nothing recurring to stop, it never renews)
      lifetime                   closes at once: one payment for ever has no "last paid day" to wait for, and nothing is refunded

    A subscription that the provider renews by itself (Stripe, PayPal "automatic") is also ended at the provider when the company closes now
    (after the commit), and its charges stop when the closing is scheduled (cancel at the end of the period): the provider never charges a
    closed company.
    Closing never deletes anything (status = closed, closed_date, closed_by). The credits left when it closes are lost
    (a row "expire" in the ledger of the wallet). The same ClosingPlan (tenshi/billing/ClosingPlan.ts) answers the preview and
    the real closing, so the screen never promises what the closing does not do.

    A suspended company (the platform console) can be closed, and a scheduled closing stays scheduled while it is suspended: it
    closes on its day either way.

    Billing and credits are optional modules: without them there is no subscription to look at and no credits to lose.
*/

/** What GET /organization/close_preview answers. */
export interface ClosingPreview {
    organization_id: string;
    /** now = it closes at once; at_period_end = it closes on closes_at */
    closing: "now" | "at_period_end";
    reason: ClosingReason | "already_scheduled";
    /** The day it closes (the last paid day) when closing is at_period_end, else null */
    closes_at: string | null;
    /** The last paid moment (null when nothing is paid ahead) */
    paid_until: string | null;
    /** A charge would be made again if nothing changed (the closing stops it) */
    recurring_charge_active: boolean;
    /** The credits that would be lost (null when the credits module is off) */
    credits_lost: number | null;
    members_losing_access: number;
    plan_code: string | null;
    subscription_status: string | null;
    /** true: the closing is already scheduled (undo it with POST /organization/close_undo) */
    already_scheduled: boolean;
}

/** What closing or undoing answers. */
export interface ClosingResult {
    id: string;
    status: "closed" | "closing_scheduled";
    closes_at: string | null;
    sessions_ended: number;
    credits_lost: number;
}

/** The most organizations one run of the job closes (the rest waits for the next run). */
const JOB_BATCH = 100;

const iso = (date: Date | null): string | null => (date === null ? null : new Date(date).toISOString());

const isScheduled = (organization: Organization): boolean => organization.closing_at !== null && organization.closing_at !== undefined;

export class OrganizationClosingService {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly sessions: UserSessionService = new UserSessionService(),
                private readonly subscriptions: SubscriptionService = new SubscriptionService(),
                private readonly visits: OrganizationSupportVisitRepository = new OrganizationSupportVisitRepository()) {}

    private billingOn(): boolean {
        return moduleRegistry.isActive("billing");
    }

    private creditsOn(): boolean {
        return moduleRegistry.isActive("credits");
    }

    /**
     * Who may close [id] (or see what closing it would do): the super admin any company; anybody else the company of their token, or
     * (2.1p) a PAUSED client workspace that the agency of their token still owns: nobody can enter it to close it from inside. Anything
     * else is 404: it never says whether another company exists.
     */
    async assertMayClose(actor: RoleActor, id: string, activeOrganizationId: string | null): Promise<void> {
        if (actor.isSuperAdmin || id === activeOrganizationId) return;
        if (activeOrganizationId !== null) {
            const organization = await this.organizations.findOrganization(id);
            const handedOver = organization?.transferred_at !== null && organization?.transferred_at !== undefined;
            const paused = organization?.paused_at !== null && organization?.paused_at !== undefined;
            if (organization !== null && organization.parent_id === activeOrganizationId && !handedOver && paused) return;
        }
        throw new OrganizationRuleError("not_found", "The organization does not exist");
    }

    /** The organization [id] while it is not closed: active or suspended (a missing one is a 404 rule; a closed one is a 409 rule). */
    private async activeOrganization(id: string): Promise<Organization> {
        const organization = await this.organizations.findOrganization(id);
        if (organization === null) throw new OrganizationRuleError("not_found", "The organization does not exist");
        if (organization.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        return organization;
    }

    /** The current subscription of [id] and what closing means for it (null subscription: the free plan). */
    private async planOf(id: string, now: Date): Promise<{ subscription: Subscription | null; plan: ClosingPlan }> {
        const subscription = this.billingOn() ? await this.subscriptions.records.currentOf(id) : null;
        const price = subscription ? await getPrice(subscription.price_id) : null;
        return { subscription, plan: closingPlanOf(subscription, price ?? null, now) };
    }

    /** The credits [id] would lose (null when the credits module is off). */
    private async creditsAtRisk(id: string): Promise<number | null> {
        if (!this.creditsOn()) return null;
        return (await creditService().balanceOf(organizationOwner(id))).available;
    }

    /** GET /organization/close_preview: what closing [id] would do, changing nothing. */
    async preview(id: string, now: Date = new Date()): Promise<ClosingPreview> {
        const organization = await this.activeOrganization(id);
        const { subscription, plan } = await this.planOf(id, now);
        const scheduled = organization.closing_at !== null && organization.closing_at !== undefined;
        const closesAt = scheduled ? new Date(organization.closing_at as Date) : plan.when === "at_period_end" ? plan.paidUntil : null;
        return {
            organization_id: id,
            closing: scheduled || plan.when === "at_period_end" ? "at_period_end" : "now",
            reason: scheduled ? "already_scheduled" : plan.reason,
            closes_at: iso(closesAt),
            paid_until: iso(plan.paidUntil),
            recurring_charge_active: plan.recurringChargeActive,
            credits_lost: await this.creditsAtRisk(id),
            members_losing_access: await this.organizations.countActiveMembers(id),
            plan_code: subscription?.plan_code ?? null,
            subscription_status: subscription?.status ?? null,
            already_scheduled: scheduled,
        };
    }

    /**
     * DELETE /organization/delete?id=: closes [id] (the active organization of the actor; the platform super admin closes any):
     * on the last paid day when a period is paid ahead, at once otherwise (see the top).
     */
    async close(actor: RoleActor, id: string, activeOrganizationId: string | null, context: EventContext, now: Date = new Date()): Promise<ClosingResult> {
        await this.assertMayClose(actor, id, activeOrganizationId);
        const organization = await this.activeOrganization(id);
        if (organization.closing_at !== null && organization.closing_at !== undefined) {
            throw organizationRule("closing_scheduled", ConstMessagesJson.ORGANIZATION_CLOSING_ALREADY);
        }
        const { plan } = await this.planOf(id, now);
        if (plan.when === "now") {
            const closed = await this.closeNow(id, actor.userId, context, false, now);
            if (closed === null) throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
            return closed;
        }
        return this.schedule(id, actor.userId, plan, context);
    }

    /** Locks [id] inside the transaction and checks it again: a closing, an undo or the job at the same moment waits for the lock. */
    private async lockedActive(id: string): Promise<Organization> {
        const current = await this.organizations.lockOrganization(id);
        if (current === null || current.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
        return current;
    }

    /** The closing waits for the last paid day: the recurring charges stop now and the day is written down. */
    private async schedule(id: string, userId: string, plan: ClosingPlan, context: EventContext): Promise<ClosingResult> {
        const closesAt = plan.paidUntil as Date;
        const billing = new PendingEvents();
        await runWithTenant(id, () => withTransaction(async () => {
            // Two closings at once: the second one sees the first under the lock
            if (isScheduled(await this.lockedActive(id))) throw organizationRule("closing_scheduled", ConstMessagesJson.ORGANIZATION_CLOSING_ALREADY);
            let subscriptionId: number | null = null;
            if (this.billingOn() && plan.stopRecurring) {
                const result = await this.subscriptions.cancelOwnerAtPeriodEnd(id, context);
                billing.addAll(result.events);
                subscriptionId = result.changed && result.subscription ? result.subscription.id : null;
            }
            await this.organizations.update(id, { closing_at: closesAt, closing_requested_by: userId, closing_subscription_id: subscriptionId }, false);
            await eventBus.publish("organization.closing_scheduled", { organizationId: id, closesAt: closesAt.toISOString(), recurringStopped: plan.stopRecurring, context });
        }));
        await billing.publish();
        return { id, status: "closing_scheduled", closes_at: closesAt.toISOString(), sessions_ended: 0, credits_lost: 0 };
    }

    /** POST /organization/close_undo: the owner changes its mind before the day: nothing closes and the subscription goes on. */
    async undo(id: string, context: EventContext): Promise<{ id: string; status: "active"; subscription_resumed: boolean }> {
        const organization = await this.activeOrganization(id);
        if (organization.closing_at === null || organization.closing_at === undefined) {
            throw organizationRule("closing_not_scheduled", ConstMessagesJson.ORGANIZATION_CLOSING_NONE);
        }
        // The provider that was told to end the subscription renews it again: before the transaction (never an HTTP call inside one)
        const stopped = this.billingOn() ? organization.closing_subscription_id ?? null : null;
        const billing = stopped === null ? new PendingEvents() : await runWithTenant(id, () => this.subscriptions.resumeOwnerAtProvider(id, context, stopped));
        const resumed = await runWithTenant(id, () => withTransaction(async () => {
            // The job may be closing it right now: under the lock, either it is still scheduled here or it is already closed
            const current = await this.lockedActive(id);
            if (!isScheduled(current)) throw organizationRule("closing_not_scheduled", ConstMessagesJson.ORGANIZATION_CLOSING_NONE);
            let subscriptionResumed = false;
            if (this.billingOn() && current.closing_subscription_id !== null && current.closing_subscription_id !== undefined) {
                // Only the subscription this closing stopped: one the owner canceled on its own stays canceled
                const result = await this.subscriptions.resumeOwner(id, context, current.closing_subscription_id, new Date(), new PendingEvents());
                billing.addAll(result.events);
                subscriptionResumed = result.resumed;
            }
            await this.organizations.update(id, { closing_at: null, closing_requested_by: null, closing_subscription_id: null }, false);
            await eventBus.publish("organization.closing_canceled", { organizationId: id, subscriptionResumed, context });
            return subscriptionResumed;
        }));
        await billing.publish();
        return { id, status: "active", subscription_resumed: resumed };
    }

    /**
     * Closes [id] now: its subscription ends (no refund), the credits left are lost, the state is "closed" and every session in
     * it ends. [byJob]: the scheduled day came (nobody asked just now). Answers null when, under the lock, there is nothing to
     * close any more: it was already closed, or (for the job) the owner undid the closing after the job read its list.
     */
    private async closeNow(id: string, userId: string | null, context: EventContext, byJob: boolean, now: Date = new Date()): Promise<ClosingResult | null> {
        const billing = new PendingEvents();
        const done = await runWithTenant(id, () => withTransaction(async () => {
            const current = await this.organizations.lockOrganization(id);
            if (current === null || current.status === "closed") return null;
            if (byJob && (!isScheduled(current) || new Date(current.closing_at as Date) > now)) return null;
            if (this.billingOn()) {
                // A closing never leaves a charge behind: the provider that renews it by itself is ended after the commit, and again until it confirms it
                const ended = await this.subscriptions.endOwnerNow(id, context);
                if (ended) billing.addAll(ended.events);
            }
            const creditsLost = this.creditsOn()
                ? await creditService().forfeit(organizationOwner(id), "the organization was closed", `closure:${id}`) : 0;
            // A suspended company that closes leaves the suspension behind: it is closed now (the audit keeps the history)
            await this.organizations.update(id, { status: "closed", closed_date: new Date(), closed_by: userId, closing_at: null,
                                                 closing_requested_by: null, closing_subscription_id: null,
                                                 suspended_at: null, suspended_reason: null, suspended_by: null }, false);
            const sessions = [...await this.sessions.endInOrganization(id, null, "organization_closed", userId),
                              ...await endAgencyTeamSessions(this.sessions, id, null, "organization_closed", userId)];
            await this.visits.endOfOrganization(id, new Date());
            await eventBus.publish("organization.closed", { organizationId: id, sessionsEnded: sessions.length, creditsLost, byJob, context });
            return { sessions, creditsLost };
        }));
        if (done === null) return null;
        forgetOrganizationStatus(id);
        await billing.publish();
        await markSessionsEnded(done.sessions);
        return { id, status: "closed", closes_at: null, sessions_ended: done.sessions.length, credits_lost: done.creditsLost };
    }

    /**
     * The job tenshi:organization-closings: closes the organizations whose scheduled day has come. One that fails does not stop the
     * others (the next run tries it again). Answers how many were closed.
     */
    async runDueClosings(now: Date = new Date()): Promise<number> {
        let closed = 0;
        for (const id of await this.organizations.dueClosings(now, JOB_BATCH)) {
            try {
                const organization = await this.organizations.findOrganization(id);
                if (await this.closeNow(id, organization?.closing_requested_by ?? null, systemContext(), true, now) !== null) closed++;
            } catch (error) {
                // Stays scheduled: the next run (10 minutes later) tries again; the log has the reason
                console.error(`Closing the organization ${id} failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return closed;
    }
}

let shared: OrganizationClosingService | null = null;

/**
 * The shared instance, made on its first use. Made at import time it would open the database as a side effect of an
 * import (the installer loads every module to read the catalog): see test/unit/ImportWithoutDatabase.test.ts.
 */
export function organizationClosingService(): OrganizationClosingService {
    shared ??= new OrganizationClosingService();
    return shared;
}
