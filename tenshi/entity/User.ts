// tenshi/entity/User.ts
import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** BIGINT columns come back as text from the driver: numbers in the entity. */
const bigintAsNumber = {
  to: (value: number | null | undefined) => value,
  from: (value: string | number | null) => (value === null || value === undefined ? null : Number(value)),
};

@Entity("users")
// The users of a role (roles in use, the guard of the last super admin)
@Index("IDX_users_role_code", ["role_code"])
export class User {
  // UUID: the native UUID type on MariaDB 10.7+, varchar(36) on MySQL (the migrations follow
  // the same rule as TypeORM, see uuidColumnType in MigrationHelpers.ts)
  @PrimaryGeneratedColumn("uuid")
  id: string;

  @Column({ type: "int", unsigned: true, nullable: true })
  card_id: number | null;

  @Column({ type: "varchar", length: 250 })
  first_name: string;

  @Column({ type: "varchar", length: 250 })
  last_name: string;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  bio: string;

  @Column({ type: "varchar", length: 250, unique: true })
  email: string;

  @Column({ type: "varchar", length: 250, unique: true, nullable: true, default: null })
  user_name: string;

  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  phone_number: string | null;

  @Column({ type: "varchar", length: 250 })
  password: string;

  @Column({ type: "enum", enum: ["M", "F", "O"], nullable: true })
  gender: "M" | "F" | "O" | null;

  @Column({ type: "datetime", nullable: true, default: null })
  birth_date: Date | null;

  @Column({ type: "varchar", length: 3, nullable: true, default: null })
  country_iso_code: string | null;

  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  city_name: string | null;

  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  postal_code: string | null;

  @Column({ type: "varchar", length: 100 })
  role_code: string;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_active_from_email: boolean;

  @Column({ type: "enum", enum: ["active", "pending", "suspended", "closed"], default: "pending" })
  account_status: "active" | "pending" | "suspended" | "closed";

  @Column({ type: "int", unsigned: true, default: 0 })
  fail_login_number: number;

  @Column({ type: "varchar", length: 400, nullable: true, default: null })
  forgot_password_token: string | null;

  @Column({ type: "varchar", length: 400, nullable: true, default: null })
  active_register_token: string | null;

  @Column({ type: "decimal", precision: 11, scale: 8, nullable: true, default: null })
  latitude: number | null;

  @Column({ type: "decimal", precision: 11, scale: 8, nullable: true, default: null })
  longitude: number | null;

  @Column({ type: "varchar", length: 10, nullable: true, default: "en" })
  language: string | null;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  profile_picture_url: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  last_login_at: Date | null;

  @Column({ type: "varchar", length: 45, nullable: true, default: null })
  login_ip_address: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  two_factor_enabled: boolean;

  @Column({ type: "enum", enum: ["SMS", "EMAIL", "TOTP", null], nullable: true, default: null })
  two_factor_type: "SMS" | "EMAIL" | "TOTP" | null;

  // The TOTP secret, encrypted with AES-256-GCM (TWO_FACTOR.ENCRYPTION_KEY, see tenshi/security/SecretBox.ts).
  // While two_factor_enabled is 0 it holds the secret of a setup not confirmed yet
  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  two_factor_secret: string | null;

  // The last TOTP time step accepted (Unix seconds / 30): the same code is never accepted twice
  @Column({ type: "bigint", unsigned: true, nullable: true, default: null, transformer: bigintAsNumber })
  two_factor_last_step: number | null;

  // false for accounts created by a social login (their random password is unknown to everybody):
  // such an account cannot unlink its last login provider until it sets a password (forgot password)
  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  has_password: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  verified_at: Date | null;

  // After FAIL_LOGIN_MAX_NUMBER wrong passwords the account is locked until this moment
  // (SERVER.FAIL_LOGIN_LOCK_MINUTES); null = not locked
  @Column({ type: "datetime", nullable: true, default: null })
  locked_until: Date | null;

  // Unix seconds: tokens signed before it are refused (logout of every session, password reset).
  // Shared by every process through the database; null = no session was closed
  @Column({ type: "bigint", unsigned: true, nullable: true, default: null, transformer: bigintAsNumber })
  sessions_valid_after: number | null;

  // POST /me/email: the new address waits here until its link is opened (2.1). The token is kept only as a SHA-256 hash.
  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  pending_email: string | null;

  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  pending_email_token_hash: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  pending_email_expires_at: Date | null;

  // The delivery state of the emails of the account (2.1): "ok", "unsubscribed" (no news), "bounced" (the address does not
  // receive: nothing is sent) or "complained" (marked as spam: no news). See tenshi/services/EmailServices/EmailDelivery.ts
  @Column({ type: "enum", enum: ["ok", "unsubscribed", "bounced", "complained"], default: "ok" })
  email_status: "ok" | "unsubscribed" | "bounced" | "complained";

  @Column({ type: "datetime", nullable: true, default: null })
  email_status_updated_at: Date | null;
}
