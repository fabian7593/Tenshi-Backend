import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";

/**
 * A receipt (table receipts, module payments): one per succeeded payment (unique payment_id), numbered
 * "<PREFIX><YEAR>-<6 digits>" without gaps. The snapshot is the JSON taken when it was issued, so the plan, the prices and
 * the billing details can change later and the receipt stays as it was. A refund adds a note when it is shown; it never
 * changes the number or the lines.
 */
@Entity("receipts")
@Index("IDX_receipts_payment", ["payment_id"], { unique: true })
@Index("IDX_receipts_number", ["number"], { unique: true })
@Index("IDX_receipts_owner", ["owner_id", "issued_at"])
@Index("IDX_receipts_user", ["user_id"])
export class Receipt {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 40 })
  number: string;

  @Column({ type: "int", unsigned: true })
  payment_id: number;

  /** The billing owner (the organization in multi-tenant mode, the user in single mode) */
  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  /** Who paid */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "varchar", length: 10 })
  currency: string;

  /** What was charged, in minor units */
  @Column({ type: "bigint", unsigned: true, default: 0, transformer: bigintAsNumber })
  total: number;

  @Column({ type: "varchar", length: 10, default: "en" })
  language: string;

  /** JSON text of ReceiptSnapshot (tenshi/payments/Receipts.ts) */
  @Column({ type: "longtext" })
  snapshot: string;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  issued_at: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}

/** The last receipt number given per prefix and year (table receipt_counters). Its row is locked while a number is taken. */
@Entity("receipt_counters")
@Index("IDX_receipt_counters_prefix_year", ["prefix", "year"], { unique: true })
export class ReceiptCounter {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 20 })
  prefix: string;

  @Column({ type: "smallint", unsigned: true })
  year: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  last_number: number;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
