import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** 3.1.3: how a wallet pays its AI by itself. */
export type AutoPayMode = "top_up" | "overage";

/**
 * 3.1.3: the automatic payments of one wallet (table credit_auto_pay, one row per wallet), chosen by its owner.
 *   top_up    when the available credits go below [threshold], the pack [pack_id] is bought with the principal card,
 *             at most [max_per_month] times a month (prepaid: no risk).
 *   overage   when the credits run out, the AI goes on up to [overage_limit] credits (never more than the plan allows),
 *             paid later: a pack each time [owed] reaches its credits, and what is left at the end of the month.
 * A charge that fails pauses it ([paused_at]); an overage that failed also pauses the AI until it is paid.
 */
@Entity("credit_auto_pay")
@Index("IDX_credit_auto_pay_wallet", ["wallet_id"], { unique: true })
export class CreditAutoPay {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  wallet_id: number;

  /** The organization of the wallet (multi-tenant), or null */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 10 })
  mode: AutoPayMode;

  /** false = the owner turned it off (an overage still owed is charged at the end of the month) */
  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  is_active: boolean;

  /** The pack it buys (top_up), or whose price per credit the overage pays */
  @Column({ type: "int", unsigned: true })
  pack_id: number;

  /** top_up: it buys when the available credits go below this */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  threshold: number;

  /** top_up: the most purchases a month */
  @Column({ type: "int", unsigned: true, default: 0 })
  max_per_month: number;

  /** overage: the most credits used and not paid yet */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  overage_limit: number;

  /** overage: the credits used and not paid yet */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  owed: number;

  /** overage: the month the credits owed started ("2026-12", UTC); they are charged when that month ends */
  @Column({ type: "char", length: 7, nullable: true, default: null })
  owed_since: string | null;

  /** The month [charges] counts ("2026-12", UTC) */
  @Column({ type: "char", length: 7, nullable: true, default: null })
  month: string | null;

  /** The automatic charges started in [month] */
  @Column({ type: "int", unsigned: true, default: 0 })
  charges: number;

  /** Every charge started (the Idempotency-Key of each one: auto-pay:<id>:<n>) */
  @Column({ type: "int", unsigned: true, default: 0 })
  charge_seq: number;

  /** A charge is on its way (no other one starts; ignored after 30 minutes, an answer that never came) */
  @Column({ type: "datetime", nullable: true, default: null })
  charging_since: Date | null;

  /** A charge failed: nothing more is charged by itself until the owner retries (POST /me/credits/auto-pay/retry) */
  @Column({ type: "datetime", nullable: true, default: null })
  paused_at: Date | null;

  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  pause_reason: string | null;

  /** The member who set it: the payer of its charges */
  @Column({ type: "varchar", length: 100 })
  payer_id: string;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
