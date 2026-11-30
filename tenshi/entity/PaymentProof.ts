import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * The receipt of a manual payment (SINPE Movil, bank transfer) the customer uploaded (table
 * payment_proofs). The file lives in the FileStorage (FILE_STORAGE), never in a public folder; only
 * its key is stored here. An admin approves it (the payment succeeds) or rejects it (it fails).
 */
@Entity("payment_proofs")
@Index("IDX_payment_proofs_payment", ["payment_id"])
export class PaymentProof {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "int", unsigned: true })
  payment_id: number;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The key of the file in the FileStorage */
  @Column({ type: "varchar", length: 512 })
  file_key: string;

  @Column({ type: "varchar", length: 255 })
  file_name: string;

  @Column({ type: "varchar", length: 100 })
  content_type: string;

  @Column({ type: "int", unsigned: true })
  size: number;

  /** submitted, approved, rejected */
  @Column({ type: "varchar", length: 20, default: "submitted" })
  status: string;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  reviewed_by: string | null;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  review_note: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  reviewed_at: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
