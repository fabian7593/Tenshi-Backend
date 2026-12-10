import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * The kinds of price:
 *   recurring  renews every interval_count x interval (day, week, month or year): monthly, quarterly
 *              (3 months), half-yearly (6 months), yearly...
 *   lifetime   one payment, it never ends
 *   prepaid    period_count periods paid at once, without automatic renewal (good for SINPE or a
 *              manual payment): it ends after the last period, with a notice before
 */
export type PriceType = "recurring" | "lifetime" | "prepaid";
export const PRICE_TYPES: ReadonlyArray<PriceType> = Object.freeze(["recurring", "lifetime", "prepaid"]);

/** The unit of the period of a price. */
export type PriceInterval = "day" | "week" | "month" | "year";
export const PRICE_INTERVALS: ReadonlyArray<PriceInterval> = Object.freeze(["day", "week", "month", "year"]);

/**
 * One price of a plan (table plan_prices): an amount in minor units (cents, an integer, never a
 * decimal number) of one currency, and how it is charged.
 *
 * A price that was already used by a subscription or a payment is never edited (the history must
 * say what was sold): it is archived and a new one is created. An archived price is not sold any
 * more; the subscriptions on it keep it.
 */
@Entity("plan_prices")
@Index("IDX_plan_prices_plan_status", ["plan_id", "status"])
export class PlanPrice {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  plan_id: number;

  /** recurring, lifetime or prepaid */
  @Column({ type: "varchar", length: 20, default: "recurring" })
  type: string;

  /** Minor units of currency (700 = US$7.00); 0 only for a free plan */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  amount: number;

  /** 2.1r: true = the amount is per person and period; the company buys a number of seats (subscriptions.quantity). Never a lifetime price */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  per_seat: boolean;

  /** ISO 4217 ("USD", "CRC") */
  @Column({ type: "char", length: 3 })
  currency: string;

  /** day, week, month or year (the length of one period); null for lifetime */
  @Column({ type: "varchar", length: 10, nullable: true, default: null })
  interval: string | null;

  /** How many intervals one period has (3 months = quarterly) */
  @Column({ type: "int", unsigned: true, default: 1 })
  interval_count: number;

  /** prepaid: how many periods one payment covers */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  period_count: number | null;

  /** Days of free trial the first time an owner buys it (once per account, or per organization) */
  @Column({ type: "int", unsigned: true, default: 0 })
  trial_days: number;

  /** The id of this price at each provider, as JSON ({ "STRIPE": "price_..." }), for provider-managed subscriptions */
  @Column({ type: "text", nullable: true })
  provider_price_ids: string | null;

  /** active or archived */
  @Column({ type: "varchar", length: 20, default: "active" })
  status: string;

  @Column({ type: "datetime", nullable: true, default: null })
  archived_date: Date | null;

  @Column({ type: "int", default: 0 })
  sort_order: number;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
