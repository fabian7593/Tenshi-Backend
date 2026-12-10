import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";
import type { Translations } from "tenshi/i18n/Translations";

/**
 * A plan of the platform (table plans, module billing): what a subscription gives (its
 * limits, features and AI credits). The money is in its prices (plan_prices): one plan can have many
 * (monthly, yearly, lifetime, in several currencies). Plans are shared by every organization.
 *
 *   status "active"    can be bought (if is_public) and assigned
 *   status "archived"  not sold any more; the subscriptions that have it keep it
 *   is_deleted         only a plan nobody ever used (no subscription, no payment) can be deleted
 *
 * is_default marks the plan of every owner without a subscription (usually the free one): one only.
 */
@Entity("plans")
@Index("IDX_plans_code", ["code"], { unique: true })
export class Plan {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Lower case letters, digits, "_" or "-" (it never changes: subscriptions and payments keep it) */
  @Column({ type: "varchar", length: 50 })
  code: string;

  @Column({ type: "varchar", length: 150 })
  name: string;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  description: string | null;

  /** name and description in other languages (tenshi/i18n/Translations.ts); null = only the original */
  @Column({ type: "json", nullable: true })
  translations: Translations | null;

  /** false = not listed by GET /plans and cannot be bought (an admin can still assign it) */
  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  is_public: boolean;

  /** The plan of the owners without a subscription (only one plan has it) */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_default: boolean;

  /** The order of GET /plans (lower first) */
  @Column({ type: "int", default: 0 })
  sort_order: number;

  /** active or archived */
  @Column({ type: "varchar", length: 20, default: "active" })
  status: string;

  @Column({ type: "datetime", nullable: true, default: null })
  archived_date: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
