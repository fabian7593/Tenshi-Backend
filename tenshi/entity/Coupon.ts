import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A coupon of the platform (table coupons): a discount on the charges of a subscription.
 *   discount_type  percent (percent_off, 1 to 100) or amount (amount_off minor units of currency)
 *   duration       once (the next charge), repeating (the next duration_periods charges) or forever
 *   limits         max_redemptions in total (null = no limit; redeemed_count counts them, checked
 *                  with the row locked), max_per_owner, expires_at, and the plans (codes) or prices
 *                  (ids) it applies to (JSON lists; empty = all)
 */
@Entity("coupons")
@Index("IDX_coupons_code", ["code"], { unique: true })
export class Coupon {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Upper case letters, digits, "_" or "-" (what the customer types) */
  @Column({ type: "varchar", length: 50 })
  code: string;

  @Column({ type: "varchar", length: 150 })
  name: string;

  /** percent or amount */
  @Column({ type: "varchar", length: 10 })
  discount_type: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  percent_off: number | null;

  @Column({ type: "bigint", unsigned: true, nullable: true, default: null, transformer: bigintAsNumber })
  amount_off: number | null;

  @Column({ type: "char", length: 3, nullable: true, default: null })
  currency: string | null;

  /** once, repeating or forever */
  @Column({ type: "varchar", length: 10, default: "once" })
  duration: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  duration_periods: number | null;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  max_redemptions: number | null;

  @Column({ type: "int", unsigned: true, default: 0 })
  redeemed_count: number;

  @Column({ type: "int", unsigned: true, default: 1 })
  max_per_owner: number;

  @Column({ type: "datetime", nullable: true, default: null })
  expires_at: Date | null;

  /** JSON list of plan codes (null or [] = every plan) */
  @Column({ type: "text", nullable: true })
  applies_to_plans: string | null;

  /** JSON list of price ids (null or [] = every price) */
  @Column({ type: "text", nullable: true })
  applies_to_prices: string | null;

  /** active or archived */
  @Column({ type: "varchar", length: 20, default: "active" })
  status: string;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}

/**
 * A coupon redeemed by an owner (table coupon_redemptions; in multi-tenant mode it belongs to the
 * organization). uses_left counts the charges it still discounts (null = forever); status "used"
 * when none is left. Unique per Idempotency-Key ("<owner>:<key>"): redeeming twice gives the same row.
 */
@Entity("coupon_redemptions")
@Index("IDX_coupon_redemptions_key", ["idempotency_key"], { unique: true })
@Index("IDX_coupon_redemptions_owner", ["owner_id", "status"])
@Index("IDX_coupon_redemptions_coupon", ["coupon_id", "owner_id"])
export class CouponRedemption {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  coupon_id: number;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** Who redeemed it */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  uses_left: number | null;

  /** active or used */
  @Column({ type: "varchar", length: 20, default: "active" })
  status: string;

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
