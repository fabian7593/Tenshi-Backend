import { Entity, PrimaryGeneratedColumn, Column } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";
import type { Translations } from "tenshi/i18n/Translations";

/**
 * A pack of credits sold with a one-time payment (table credit_packs). The price is in
 * minor units of its currency (700 = 7.00). A pack that was bought keeps its credits, price and
 * currency (deactivate it and create another one); its name and is_active can change.
 */
@Entity("credit_packs")
export class CreditPack {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 150 })
  name: string;

  /** The name in other languages (tenshi/i18n/Translations.ts); null = only the original */
  @Column({ type: "json", nullable: true })
  translations: Translations | null;

  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  credits: number;

  /** Minor units of [currency] */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  price: number;

  /** ISO 4217 */
  @Column({ type: "char", length: 3 })
  currency: string;

  /** false = it is not sold any more */
  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  is_active: boolean;

  @Column({ type: "int", default: 0 })
  sort_order: number;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
