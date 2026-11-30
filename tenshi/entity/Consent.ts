import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * A consent a user gave (table consents): which document or purpose ("terms", "privacy",
 * "marketing"...), which version of it, when, from which IP, and when it was revoked.
 *
 * Rows are never updated except to set revoked_at: the history shows what the user accepted at each
 * moment. This helps to comply with laws such as Costa Rica's Ley 8968 or the GDPR (proof of consent
 * and its withdrawal); it does not guarantee compliance by itself.
 */
@Entity("consents")
@Index("IDX_consents_user_type", ["user_id", "type"])
export class Consent {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** One of PRIVACY.CONSENT_TYPES */
  @Column({ type: "varchar", length: 50 })
  type: string;

  /** The version of the text the user accepted ("2026-01", "v3"...) */
  @Column({ type: "varchar", length: 50 })
  version: string;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  granted_at: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  revoked_at: Date | null;

  @Column({ type: "varchar", length: 45, nullable: true, default: null })
  ip_address: string | null;
}
