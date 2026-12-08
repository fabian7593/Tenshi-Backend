import { EventContext } from "@TenshiJS/events/TenshiEvents";
import { eventBus } from "@TenshiJS/events/EventBus";
import { withTransaction } from "@TenshiJS/persistance/Transaction";
import { moduleRegistry } from "@TenshiJS/modules/ModuleRegistry";
import { runWithTenant } from "@TenshiJS/tenancy/TenantContext";
import { forgetOrganizationStatus } from "@TenshiJS/tenancy/PlatformGuard";
import { markSessionsEnded } from "@TenshiJS/utils/nodeCacheUtils";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import { SubscriptionService } from "@TenshiJS/billing/SubscriptionService";
import { endAgencyTeamSessions } from "@TenshiJS/builtin/organization/services/AgencySessions";
import { UserSessionService } from "@TenshiJS/builtin/auth/services/UserSessionService";
import { OrganizationRepository, OrganizationSupportVisitRepository } from "@TenshiJS/builtin/organization/repositories/OrganizationRepositories";
import { OrganizationRuleError, organizationRule } from "@TenshiJS/builtin/organization/validations/OrganizationValidations";

/*
    The platform console: suspend and reactivate a company (the super admin; the permission organization.suspend).

    Suspending a company:
      - its status becomes "suspended" (with when, why and who); nobody of it can enter: every session in it ends, switching into
        it answers 403 organization_suspended, sign-in and refresh never land in it, and a token of it answers 403 at the door;
      - billing pauses (module billing): the current subscription is marked paused, so the jobs skip it: no renewal, no retry of a
        failed charge, no dunning email, no expiry. The credits are kept;
      - the owner gets an email with the reason (the module notification listens to organization.suspended);
      - a closing that was scheduled stays scheduled: it closes on its day, suspended or not.
      - a subscription that the PROVIDER renews by itself (Stripe, PayPal "automatic") is paused at the provider too, after the commit (Stripe
        pause_collection void, PayPal suspend), or it would keep charging. A provider that fails never stops the suspension: it is
        logged and the job tenshi:subscriptions finishes it.
    Reactivating it clears the suspension, runs billing again giving the paid days back (the period end moves forward by the time
    it was suspended), and tells the owner. The provider charges again from the new date (Stripe), or its subscription is ended and the owner pays each period
    (PayPal cannot move its date). Nothing is ever deleted.

    Every change is one transaction under the lock of the company row; its events arrive after the commit.
*/

/** What suspending answers. */
export interface SuspendResult {
    id: string;
    status: "suspended";
    suspended_at: string;
    suspended_reason: string;
    sessions_ended: number;
    billing_paused: boolean;
}

/** What reactivating answers. */
export interface ReactivateResult {
    id: string;
    status: "active";
    billing_resumed: boolean;
    days_given_back: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export class OrganizationSuspensionService {

    constructor(private readonly organizations: OrganizationRepository = new OrganizationRepository(),
                private readonly sessions: UserSessionService = new UserSessionService(),
                private readonly subscriptions: SubscriptionService = new SubscriptionService(),
                private readonly visits: OrganizationSupportVisitRepository = new OrganizationSupportVisitRepository()) {}

    private billingOn(): boolean {
        return moduleRegistry.isActive("billing");
    }

    /** After the commit: the provider that renews the subscription by itself is told (never blocks the suspension: see syncProviderPause). */
    private async syncProvider(id: string, context: EventContext): Promise<void> {
        if (!this.billingOn()) return;
        try {
            const events = await runWithTenant(id, () => this.subscriptions.syncProviderPause(id, context));
            await events.publish();
        } catch {
            // The job tenshi:subscriptions finishes what is left (provider_paused_at says what)
        }
    }

    /** POST /organization/suspend?id= { reason }: [id] is suspended by [actorId] (409 already_suspended or organization_closed; 404 when it does not exist). */
    async suspend(actorId: string, id: string, reason: string, context: EventContext, now: Date = new Date()): Promise<SuspendResult> {
        const sessionsEnded = await runWithTenant(id, () => withTransaction(async () => {
            const current = await this.organizations.lockOrganization(id);
            if (current === null) throw new OrganizationRuleError("not_found", "The organization does not exist");
            if (current.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
            if (current.status === "suspended") throw organizationRule("already_suspended", ConstMessagesJson.ORGANIZATION_ALREADY_SUSPENDED);
            const paused = this.billingOn() ? await this.subscriptions.pauseOwner(id, now) : { paused: false };
            await this.organizations.update(id, { status: "suspended", suspended_at: now, suspended_reason: reason, suspended_by: actorId }, false);
            // An agency that is suspended stops its team in its client workspaces too (2.1l.2)
            const ended = [...await this.sessions.endInOrganization(id, null, "organization_suspended", actorId),
                           ...await endAgencyTeamSessions(this.sessions, id, null, "organization_suspended", actorId)];
            const visits = await this.visits.endOfOrganization(id, now);
            await eventBus.publish("organization.suspended", { organizationId: id, reason, sessionsEnded: ended.length, billingPaused: paused.paused, context });
            for (const visitId of visits) await eventBus.publish("organization.support_ended", { organizationId: id, visitId, context });
            return { ended, paused: paused.paused };
        }));
        forgetOrganizationStatus(id);
        await markSessionsEnded(sessionsEnded.ended);
        await this.syncProvider(id, context);
        return {
            id, status: "suspended", suspended_at: now.toISOString(), suspended_reason: reason,
            sessions_ended: sessionsEnded.ended.length, billing_paused: sessionsEnded.paused,
        };
    }

    /** POST /organization/reactivate?id=: [id] works again (409 not_suspended or organization_closed; 404 when it does not exist). */
    async reactivate(id: string, context: EventContext, now: Date = new Date()): Promise<ReactivateResult> {
        const result = await runWithTenant(id, () => withTransaction(async () => {
            const current = await this.organizations.lockOrganization(id);
            if (current === null) throw new OrganizationRuleError("not_found", "The organization does not exist");
            if (current.status === "closed") throw organizationRule("organization_closed", ConstMessagesJson.ORGANIZATION_IS_CLOSED);
            if (current.status !== "suspended") throw organizationRule("not_suspended", ConstMessagesJson.ORGANIZATION_NOT_SUSPENDED);
            const billing = this.billingOn() ? await this.subscriptions.resumePausedOwner(id, now) : { resumed: false, shiftedMs: 0 };
            await this.organizations.update(id, { status: "active", suspended_at: null, suspended_reason: null, suspended_by: null }, false);
            const daysGivenBack = Math.round((billing.shiftedMs / DAY_MS) * 100) / 100;
            await eventBus.publish("organization.reactivated", {
                organizationId: id, suspendedAt: current.suspended_at ? new Date(current.suspended_at).toISOString() : null,
                billingResumed: billing.resumed, daysGivenBack, context,
            });
            return { billingResumed: billing.resumed, daysGivenBack };
        }));
        forgetOrganizationStatus(id);
        await this.syncProvider(id, context);
        return { id, status: "active", billing_resumed: result.billingResumed, days_given_back: result.daysGivenBack };
    }
}

let shared: OrganizationSuspensionService | null = null;

/**
 * The shared instance, made on its first use. Made at import time it would open the database as a side effect of an
 * import (the installer loads every module to read the catalog): see test/unit/ImportWithoutDatabase.test.ts.
 */
export function organizationSuspensionService(): OrganizationSuspensionService {
    shared ??= new OrganizationSuspensionService();
    return shared;
}
