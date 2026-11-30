import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * A recovery code of the two-factor authentication (table two_factor_recovery_codes): it logs in
 * once when the authenticator app is lost. Ten are created when 2FA is turned on.
 *
 * Only the SHA-256 of the code is stored (code_hash). A fast hash is enough here, unlike passwords:
 * the codes are random with about 59 bits (nobody can guess them from a list of common words).
 */
@Entity("two_factor_recovery_codes")
@Index("IDX_two_factor_recovery_codes_user", ["user_id"])
export class TwoFactorRecoveryCode {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "char", length: 64 })
  code_hash: string;

  /** When it was used (null = still valid) */
  @Column({ type: "datetime", nullable: true, default: null })
  used_at: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
