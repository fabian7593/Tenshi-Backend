import { Entity, PrimaryColumn, Column, Index } from "typeorm";

/**
 * A short-lived, single-use value of the login flows (table auth_tickets):
 *
 *   kind "oauth_state"          the state of an OAuth login (with its PKCE verifier and nonce)
 *   kind "oauth_exchange"       the code the front end exchanges for the tokens after an OAuth login
 *   kind "oauth_link"           the code the front end gives back to confirm the link of a provider (with the session that asked)
 *   kind "two_factor_login"     the challenge of a login that still needs the 2FA code
 *   kind "two_factor_enroll"    the challenge of a login whose role must set up 2FA first
 *
 * The value itself is never stored: only its SHA-256 (token_hash), like tenshi_revoked_tokens. It
 * lives in the database so every process of a cluster can check it, and it is marked as used in one
 * atomic UPDATE, so two requests can never use it twice. Expired rows are removed by a job.
 */
@Entity("auth_tickets")
@Index("IDX_auth_tickets_expires", ["expires_at"])
@Index("IDX_auth_tickets_user", ["user_id"])
export class AuthTicket {
  /** SHA-256 (hex) of the value given to the client */
  @PrimaryColumn({ type: "char", length: 64 })
  token_hash: string;

  /** What it is for (see the list above): a value of one kind never works as another kind */
  @Column({ type: "varchar", length: 30 })
  kind: string;

  /** The user it belongs to (null for an OAuth state before the login) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  /** Data of the flow as JSON (the PKCE verifier, the nonce, the provider...) */
  @Column({ type: "text", nullable: true })
  payload: string | null;

  /** Wrong codes sent for it (2FA challenges are burned after TWO_FACTOR.MAX_ATTEMPTS) */
  @Column({ type: "int", unsigned: true, default: 0 })
  attempts: number;

  @Column({ type: "datetime" })
  expires_at: Date;

  /** When it was used; a used ticket never works again */
  @Column({ type: "datetime", nullable: true, default: null })
  used_at: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
