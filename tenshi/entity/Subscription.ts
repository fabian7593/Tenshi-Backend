import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * The states of a subscription:
 *   trialing   in the free trial of the plan
 *   active     paid for the current period
 *   past_due   the renewal failed: still usable for PLANS.GRACE_DAYS, then it expires
 *   canceled   ended because the user (or an admin) canceled it
 *   expired    ended without a renewal
 * The first three are "current" (vigente): a user has at most one current subscription.
 */
export type SubscriptionStatus = "trialing" | "active" | "past_due" | "canceled" | "expired";

export const CURRENT_SUBSCRIPTION_STATUSES: ReadonlyArray<SubscriptionStatus> = Object.freeze(["trialing", "active", "past_due"]);

/**
 * A subscription of a user to a plan of PLANS.CATALOG (table subscriptions). A user without a
 * current subscription is on PLANS.DEFAULT_PLAN.
 *
 * "Only one current subscription per owner" is a rule of the database, not only of the code:
 * current_owner holds the owner (the user, or in multi-tenant mode the organization) while the
 * subscription is current and NULL after it ends, and it has a UNIQUE index (MariaDB and MySQL
 * allow many NULLs in a unique index). user_id is who subscribed (and pays).
 */
@Entity("subscriptions")
@Index("IDX_subscriptions_current_owner", ["current_owner"], { unique: true })
@Index("IDX_subscriptions_tenant", ["tenant_id"])
@Index("IDX_subscriptions_user", ["user_id"])
@Index("IDX_subscriptions_status_period_end", ["status", "current_period_end"])
@Index("IDX_subscriptions_provider", ["provider", "provider_subscription_id"])
@Index("IDX_subscriptions_price", ["price_id"])
@Index("IDX_subscriptions_ended", ["ended_at", "status"])
@Index("IDX_subscriptions_created", ["created_date"])
@Index("IDX_subscriptions_replaces", ["replaces_subscription_id"])
export class Subscription {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The code of the plan (table plans) */
  @Column({ type: "varchar", length: 50 })
  plan_code: string;

  /** The price it is on (table plan_prices); null for one an admin assigned without a price */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  price_id: number | null;

  /**
   * 2.1r: the seats of the company: what it bought on a per-seat price, or what the platform gave with a complimentary plan. This number is
   * its limit of members (the one of the plan does not count). null = the plan is not sold by seat (tenshi/billing/SeatPricing.ts)
   */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  quantity: number | null;

  /** A prepaid subscription ends here (it does not renew by itself); null for the others */
  @Column({ type: "datetime", nullable: true, default: null })
  expires_at: Date | null;

  /** When the notice before expires_at was published (once) */
  @Column({ type: "datetime", nullable: true, default: null })
  expiry_notified_at: Date | null;

  /** B9: the retries of the renewal charge made since it became past_due (0 when it is not; the first charge is not counted) */
  @Column({ type: "int", unsigned: true, default: 0 })
  renewal_attempts: number;

  /** B9: when the notice before the end of the free trial was published (once) */
  @Column({ type: "datetime", nullable: true, default: null })
  trial_notified_at: Date | null;

  /** The period end (current_period_end) the "pay the next period" notice was sent for; once per period (PLANS.RENEWAL_NOTICE_DAYS) */
  @Column({ type: "datetime", nullable: true, default: null })
  renewal_notified_for: Date | null;

  /** The period end the last-day reminder of that notice was sent for; once per period */
  @Column({ type: "datetime", nullable: true, default: null })
  renewal_reminded_for: Date | null;

  /** 3.1.27: the period end the notice of a long period charged by itself was sent for; once per period (PLANS.AUTO_RENEWAL_NOTICE_DAYS) */
  @Column({ type: "datetime", nullable: true, default: null })
  auto_renewal_notified_for: Date | null;

  /** A change to a cheaper price that waits for the end of the period */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  scheduled_price_id: number | null;

  /** 2.1r: the seats of that change (fewer seats keep scheduled_price_id on the same price); null = its price is not per seat */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  scheduled_quantity: number | null;

  /** What is left of a prorated credit, in minor units of its price (used on the next charges) */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  credit_balance: number;

  @Column({ type: "varchar", length: 20 })
  status: SubscriptionStatus;

  /**
   * The owner while current (the user in single mode, the organization in multi mode), NULL
   * after it ends (see the unique index above)
   */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  current_owner: string | null;

  /** B1, multi-tenant: the organization it belongs to (null in single mode) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "datetime" })
  current_period_start: Date;

  @Column({ type: "datetime" })
  current_period_end: Date;

  /** true = it ends at current_period_end instead of renewing */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  cancel_at_period_end: boolean;

  /**
   * Phase 2.1p.2: true = the platform gave the plan (POST /subscriptions): it is never charged, never becomes past_due and never gets a
   * notice to pay. expires_at is the day it ends (null: it renews by itself until the platform ends it); then the owner moves to the default plan.
   */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  complimentary: boolean;

  @Column({ type: "datetime", nullable: true, default: null })
  canceled_at: Date | null;

  /**
   * Phase 2.1o: why it was canceled: one of CANCEL_REASONS (what the owner chose) or what the platform did (SYSTEM_CANCEL_REASONS:
   * organization_closed, admin...). Filled when it is canceled, cleared when it is resumed; the event subscription.canceled and the audit keep the
   * history. null = no reason given (and every subscription canceled before 2.1o).
   */
  @Column({ type: "varchar", length: 40, nullable: true, default: null })
  cancel_reason: string | null;

  /** Phase 2.1o: what the owner wrote when it canceled (at most 500 characters); cleared together with cancel_reason */
  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  cancel_comment: string | null;

  /** Phase 2.1o: the subscription this one replaced when the owner bought another plan (it ended with cancel_reason plan_replaced); null for the rest */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  replaces_subscription_id: number | null;

  /**
   * Billing paused (the organization is suspended): the jobs skip it (no renewal, retry, dunning notice or expiry) and no charge is
   * made. null = running. On reactivation the dates move forward by the time it was paused and this goes back to null
   */
  @Column({ type: "datetime", nullable: true, default: null })
  paused_at: Date | null;

  /**
   * Phase 2.1n: since when the PROVIDER's own charges are paused too (Stripe pause_collection, PayPal suspend), for a subscription the
   * provider renews by itself. It is set when the provider confirmed the pause and cleared when it confirmed the resume (or ended the
   * subscription), so the job that retries the calls knows what is left to do (idempotent). null = the provider charges as usual.
   */
  @Column({ type: "datetime", nullable: true, default: null })
  provider_paused_at: Date | null;

  /** Since when the renewal is missing (the grace days count from here) */
  @Column({ type: "datetime", nullable: true, default: null })
  past_due_since: Date | null;

  @Column({ type: "datetime", nullable: true, default: null })
  ended_at: Date | null;

  /** The provider that charges it ("fake", "stripe", "manual"...); null for one an admin assigned */
  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  provider: string | null;

  /** The subscription at the provider, when the provider renews it by itself (Stripe "sub_...") */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  provider_subscription_id: string | null;

  /** A saved payment method the provider can charge for the renewals (a token, never card data) */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  payment_method_ref: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
