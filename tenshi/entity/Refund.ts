import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";

/**
 * A refund of a payment, total or partial (table refunds). The sum of the succeeded refunds is kept
 * in payments.amount_refunded; the payment becomes partially_refunded or refunded.
 */
@Entity("refunds")
@Index("IDX_refunds_payment", ["payment_id"])
@Index("IDX_refunds_status_created", ["status", "created_date"])
@Index("IDX_refunds_idempotency_key", ["idempotency_key"], { unique: true })
export class Refund {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  payment_id: number;

  /** Minor units */
  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  amount: number;

  @Column({ type: "char", length: 3 })
  currency: string;

  /** pending, succeeded, failed */
  @Column({ type: "varchar", length: 20 })
  status: string;

  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  provider_refund_id: string | null;

  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  reason: string | null;

  /** The admin that asked for it */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  created_by: string | null;

  /** "<admin id>:<Idempotency-Key>": the same key never creates a second refund (null for refunds made at the provider) */
  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  idempotency_key: string | null;

  /** SHA-256 of what was asked with the idempotency key (the same key with another request is refused) */
  @Column({ type: "char", length: 64, nullable: true, default: null })
  request_hash: string | null;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  failure_reason: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
