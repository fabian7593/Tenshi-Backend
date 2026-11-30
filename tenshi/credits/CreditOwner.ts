import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { requiredTenant } from "tenshi/tenancy/TenantContext";
import { Payment } from "tenshi/entity/Payment";
import { BillingPeriodEventPayload } from "tenshi/events/TenshiEvents";

/*
    Whose credits a call uses and fills (the same rule as the subscription of):

      single mode   the user
      multi mode    the active organization of the request: every member uses and fills the same
                    wallet. Without an organization it fails closed (403 TENANT_REQUIRED).

    Inside withoutTenant() (a job that acts for a user) it is the user. A call without a user and
    without an organization is a call of the system: it uses no credits. The jobs and the payments
    have no request: they take the owner from their own row (ownerOfPayment, ownerOfPeriod).
*/

export interface CreditOwner {
    type: "user" | "organization";
    id: string;
    /** The organization (multi-tenant), written in the tenant_id of every row of the wallet */
    tenantId: string | null;
}

export function userOwner(userId: string): CreditOwner {
    return { type: "user", id: userId, tenantId: null };
}

export function organizationOwner(organizationId: string): CreditOwner {
    return { type: "organization", id: organizationId, tenantId: organizationId };
}

/** The owner of what [userId] does now (see the top), or null for a call of the system. */
export function creditOwnerOf(userId: string | null): CreditOwner | null {
    const organizationId = isMultiTenant() ? requiredTenant("CreditWallet") : null;
    if (organizationId !== null) return organizationOwner(organizationId);
    return userId ? userOwner(userId) : null;
}

/** The owner a payment of a pack paid for: the organization it recorded, or its user. */
export function ownerOfPayment(payment: Payment): CreditOwner {
    return payment.organization_id ? organizationOwner(payment.organization_id) : userOwner(payment.user_id);
}

/** The owner of a period of a subscription (the event billing.period_started says it). */
export function ownerOfPeriod(event: BillingPeriodEventPayload): CreditOwner {
    return event.owner.type === "organization" ? organizationOwner(event.owner.id) : userOwner(event.owner.id);
}
