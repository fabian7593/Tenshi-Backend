import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/*
    The records of billing that hang from a subscription (module billing). In multi-tenant
    mode they belong to an organization (tenant_id; owner_id is the organization too); in single mode
    the owner is the user and tenant_id is null.
*/

/**
 * A free trial (table billing_trials): one per owner, ever (unique owner_id), whatever the plan. Its
 * row stays after the trial ends, so canceling and subscribing again never gives a second one.
 */
@Entity("billing_trials")
@Index("IDX_billing_trials_owner", ["owner_id"], { unique: true })
@Index("IDX_billing_trials_account", ["owner_account_id"], { unique: true })
export class BillingTrial {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The person behind the owner (PLANS.TRIAL_PER_OWNER_ACCOUNT): one trial per account; NULL = not counted */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  owner_account_id: string | null;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** Who started it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "varchar", length: 50 })
  plan_code: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  price_id: number | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  subscription_id: number | null;

  @Column({ type: "datetime" })
  ends_at: Date;

  /** PLANS.TRIAL_PAYMENT_METHOD when the trial started: "end" (the card is asked before it ends) or "start" (saved now, charged when it ends) */
  @Column({ type: "varchar", length: 10, default: "end" })
  card_mode: string;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}

/**
 * A change of plan (table subscription_changes): an upgrade applied at once with its prorated
 * charge or credit, or a downgrade scheduled for the end of the period. Unique per Idempotency-Key
 * ("<owner>:<key>"): the same request twice gives the same change.
 *   status: applied | scheduled | pending_payment (the prorated charge is being paid) | canceled | failed
 */
@Entity("subscription_changes")
@Index("IDX_subscription_changes_key", ["idempotency_key"], { unique: true })
@Index("IDX_subscription_changes_subscription", ["subscription_id", "status"])
export class SubscriptionChange {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  subscription_id: number;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  /** Who asked for it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  from_price_id: number | null;

  @Column({ type: "int", unsigned: true })
  to_price_id: number;

  /** 2.1r: the seats before and after (a change of seats keeps the price); null = that price is not per seat */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  from_quantity: number | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  to_quantity: number | null;

  /** 2.1r: more seats on the same price (the billing date does not move): until when the charge pays the added seats; null = any other change */
  @Column({ type: "datetime", nullable: true, default: null })
  added_seats_until: Date | null;

  /** upgrade or downgrade */
  @Column({ type: "varchar", length: 20 })
  kind: string;

  @Column({ type: "varchar", length: 20 })
  status: string;

  /** When the new price starts (now, or the end of the period) */
  @Column({ type: "datetime" })
  effective_at: Date;

  /** The unused part of the old period, in minor units (0 for more seats on the same price: the period goes on, nothing is given back) */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  credit: number;

  /** What was charged now (the new price minus the credit, never below 0; for more seats on the same price, the added seats for the time left) */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  charge: number;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  payment_id: number | null;

  @Column({ type: "varchar", length: 150 })
  idempotency_key: string;

  @Column({ type: "char", length: 64, nullable: true, default: null })
  request_hash: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}

/**
 * One period of a subscription that started (table subscription_periods): unique per subscription
 * and start, so the event billing.period_started is published once per period (gives the
 * credits of the plan on it).
 */
@Entity("subscription_periods")
@Index("IDX_subscription_periods_start", ["subscription_id", "period_start"], { unique: true })
export class SubscriptionPeriod {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  subscription_id: number;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  @Column({ type: "varchar", length: 50 })
  plan_code: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  price_id: number | null;

  /** 2.1r: the seats of the period (seats added in the middle of it are counted from that moment); null = not sold by seat */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  quantity: number | null;

  @Column({ type: "datetime" })
  period_start: Date;

  @Column({ type: "datetime" })
  period_end: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}

/**
 * A charge that came to 0 (table subscription_free_charges): a subscription or a renewal paid with a coupon of 100 % or with the
 * credit of the owner has no payment row, so this row is what its Idempotency-Key answers (like a payment answers its own). Unique per
 * key: "<user>:<key>" for a request (the same as payments), "renewal:<subscription>:<end>" for the job that renews by itself. It is
 * written in the same transaction that renews, first, so the unique index decides which of two requests with the same key wins.
 *   purpose: subscription | renewal
 */
@Entity("subscription_free_charges")
@Index("IDX_subscription_free_charges_key", ["idempotency_key"], { unique: true })
@Index("IDX_subscription_free_charges_subscription", ["subscription_id"])
export class SubscriptionFreeCharge {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The subscription it started or renewed (filled when the charge is applied: a new subscription has no id before) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  subscription_id: number | null;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  /** Who asked for it; null for the job that renews by itself */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "varchar", length: 20 })
  purpose: string;

  @Column({ type: "varchar", length: 50 })
  plan_code: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  price_id: number | null;

  /** The price of the list, in minor units */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  amount: number;

  /** What the coupon took off */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  discount: number;

  /** What it took from the credit balance of the subscription */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  credit: number;

  @Column({ type: "varchar", length: 150 })
  idempotency_key: string;

  @Column({ type: "char", length: 64, nullable: true, default: null })
  request_hash: string | null;

  /** The period that this charge paid */
  @Column({ type: "datetime" })
  period_start: Date;

  @Column({ type: "datetime" })
  period_end: Date;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
