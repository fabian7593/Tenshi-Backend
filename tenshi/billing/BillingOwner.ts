import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { requiredTenant } from "tenshi/tenancy/TenantContext";
import { Subscription } from "tenshi/entity/Subscription";
import { Payment } from "tenshi/entity/Payment";

/*
    Who a subscription, its usage counters, its trial, its changes and its redeemed coupons belong
    to (following the recommendation of):

      single mode   the user (as always)
      multi mode    the organization of the request (TenantContext): every member shares its plan;
                    the member who pays is still recorded (user_id). Without an organization the
                    request is refused (403 TENANT_REQUIRED: fail closed).

    The jobs and the webhooks have no request: they take the owner from the row itself
    (ownerOfSubscription) and run inside runWithTenant(<its organization>).
*/

export interface BillingOwner {
    /** The user (single) or the organization (multi): the key of current_owner, owner_id... */
    ownerId: string;
    /** The organization (multi), or null (single) */
    tenantId: string | null;
    /** The account that acts (pays, redeems, changes) */
    userId: string;
}

/** The owner of what [userId] buys or uses now (see the top). */
export function billingOwnerOf(userId: string): BillingOwner {
    if (!isMultiTenant()) return { ownerId: userId, tenantId: null, userId };
    const organizationId = requiredTenant("Subscription");
    if (organizationId === null) {
        // Inside withoutTenant (a job): the user itself; the callers of the jobs pass the owner of the row instead
        return { ownerId: userId, tenantId: null, userId };
    }
    return { ownerId: organizationId, tenantId: organizationId, userId };
}

/** The owner of the organization [organizationId] chosen by the platform (not the one of the request); [userId] is the member recorded as its payer. */
export function ownerOfOrganization(organizationId: string, userId: string): BillingOwner {
    return { ownerId: organizationId, tenantId: organizationId, userId };
}

/** The owner of what [payment] buys: the organization it recorded, or its user (a payment that succeeds has no request). */
export function ownerOfPaid(payment: Pick<Payment, "organization_id" | "user_id">): BillingOwner {
    return { ownerId: payment.organization_id ?? payment.user_id, tenantId: payment.organization_id ?? null, userId: payment.user_id };
}

/** The owner of an existing subscription (jobs, webhooks: no request). */
export function ownerOfSubscription(subscription: Subscription): BillingOwner {
    return {
        ownerId: subscription.current_owner ?? subscription.tenant_id ?? subscription.user_id,
        tenantId: subscription.tenant_id ?? null,
        userId: subscription.user_id,
    };
}
