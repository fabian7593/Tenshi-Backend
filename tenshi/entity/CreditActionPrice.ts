import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";
import type { Translations } from "tenshi/i18n/Translations";

/**
 * Phase 2.1p.2: what an action of the application costs in credits (table credit_action_prices). The action is declared in the
 * code (declareCreditAction: code, credits, name, description) and the start adds its row once; the platform edits the price, the
 * name and whether it is active (PUT /credit_action_price/edit). A route charges it with spendCredits(code). An inactive action is free.
 */
@Entity("credit_action_prices")
@Index("IDX_credit_action_prices_code", ["code"], { unique: true })
export class CreditActionPrice {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The code of the action in the code ("product_description"): it never changes */
  @Column({ type: "varchar", length: 100 })
  code: string;

  /** What the screens show ("Write a product description") */
  @Column({ type: "varchar", length: 150 })
  name: string;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  description: string | null;

  /** name and description in other languages (tenshi/i18n/Translations.ts); null = only the original */
  @Column({ type: "json", nullable: true })
  translations: Translations | null;

  /** What one run of the action costs */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  credits: number;

  /** false = the platform turned it off: the action is free (nothing is reserved nor charged) */
  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  is_active: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
