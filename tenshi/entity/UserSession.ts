import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** How a session started ("switch": another session changed its organization, multi-tenant). */
export type SessionMethod = "password" | "oauth" | "switch" | "support";

/** Why a session ended. */
export type SessionEndReason =
  | "logout" | "logout_all" | "revoked_by_user" | "revoked_by_admin"
  | "password_reset" | "password_changed" | "role_changed" | "account_deleted" | "account_closed" | "account_suspended"
  // A refresh token that was already rotated came back: the session is closed (2.1)
  | "refresh_token_reused"
  // AUTH.SESSIONS.MAX_PER_USER: a new login closed the oldest sessions (2.1)
  | "session_limit"
  // The email of the account changed (POST /me/email): the other sessions end (2.1)
  | "email_changed"
  // A2b (multi-tenant): the user changed of organization, left it or was removed, got another role
  // in it, or the organization was closed
  | "organization_switched" | "organization_removed" | "organization_role_changed" | "organization_closed"
  // The platform console: the organization was suspended, or a support visit ended (by itself, by the super admin or by a new visit)
  | "organization_suspended" | "support_ended"
  // 2.1p: the client workspace of the session was paused (the plan of its agency shrank, or the agency paused it)
  | "workspace_paused";

/**
 * One session of a user (table user_sessions): from a login until its logout, its revocation or
 * the end of its refresh token. The access and refresh tokens carry its id (claim "sid").
 *
 * last_activity_at is written by the refresh of the token and, at most every
 * SESSIONS.ACTIVITY_WRITE_SECONDS, by the requests of the session (never on every request).
 * Rows older than SESSIONS.RETENTION_DAYS are deleted by a daily job.
 */
@Entity("user_sessions")
@Index("IDX_user_sessions_user", ["user_id", "started_at"])
@Index("IDX_user_sessions_started", ["started_at"])
// The open sessions of an organization (closed when a member leaves or the organization closes)
@Index("IDX_user_sessions_organization", ["organization_id", "ended_at"])
// The open sessions that came in through an agency (ended when that access ends)
@Index("IDX_user_sessions_via_agency", ["via_agency_id", "ended_at"])
export class UserSession {
  /** A random UUID (the "sid" of the tokens) */
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** "password" or "oauth" ("switch" when it continues another session in a new organization) */
  @Column({ type: "varchar", length: 20 })
  method: SessionMethod;

  /** Multi-tenant: the organization of its tokens (claim "org"); null in single mode or with none chosen */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  /** 2.1l.2: the agency whose rule let the person into [organization_id] (a client workspace); null for every other session */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  via_agency_id: string | null;

  /** The provider of a social login ("google", "github"...), null for a password */
  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  provider: string | null;

  /** Whether the second factor (2FA) was used */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  two_factor: boolean;

  @Column({ type: "varchar", length: 45, nullable: true, default: null })
  ip_address: string | null;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  user_agent: string | null;

  /** What the client says about itself (header device-info: platform and environment) */
  @Column({ type: "varchar", length: 200, nullable: true, default: null })
  device: string | null;

  @Column({ type: "datetime" })
  started_at: Date;

  @Column({ type: "datetime" })
  last_activity_at: Date;

  /** When its refresh token expires: the session cannot last longer */
  @Column({ type: "datetime" })
  expires_at: Date;

  /**
   * SHA-256 (hex) of the refresh token the session holds now, never the token. Rotation (JWT.REFRESH_TOKEN.ROTATE)
   * compares the hash of the token it receives with this one: another hash means an old token was used again.
   * Every login writes it. The column accepts null, but a session without a hash is not valid: a refresh closes it.
   */
  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  refresh_token_hash: string | null;

  /** The hash of the refresh token held before the last rotation (for the grace window of REUSE_GRACE_SECONDS) */
  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  previous_refresh_hash: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  refresh_rotated_at: Date | null;

  /** The refresh token of the last rotation, ENCRYPTED (SecretBox), given again to a refresh inside the grace window */
  @Column({ type: "text", nullable: true })
  refresh_successor: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  ended_at: Date | null;

  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  end_reason: SessionEndReason | null;

  /** Who closed it (the user, an administrator), null for the system */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  ended_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
