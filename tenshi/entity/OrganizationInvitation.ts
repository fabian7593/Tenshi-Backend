import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The state of an invitation: it is accepted once, or revoked; after expires_at it is useless. */
export type InvitationStatus = "pending" | "accepted" | "revoked";

/**
 * An invitation to an organization (multi-tenant,; table organization_invitations). The
 * token is shown once to whoever invites; only its SHA-256 is kept. It works once, before
 * expires_at, and only for a user whose email is the invited one. A tenant entity (organization_id).
 */
@Entity("organization_invitations")
@Index("UQ_organization_invitations_token", ["token_hash"], { unique: true })
@Index("IDX_organization_invitations_organization", ["organization_id", "status"])
@Index("IDX_organization_invitations_email", ["email"])
export class OrganizationInvitation {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 36 })
  organization_id: string;

  /** The invited email, in lower case */
  @Column({ type: "varchar", length: 250 })
  email: string;

  /** The role the user gets when accepting */
  @Column({ type: "varchar", length: 100 })
  role_code: string;

  /** SHA-256 (hex) of the token: the token itself is never stored */
  @Column({ type: "varchar", length: 64 })
  token_hash: string;

  @Column({ type: "enum", enum: ["pending", "accepted", "revoked"], default: "pending" })
  status: InvitationStatus;

  @Column({ type: "datetime" })
  expires_at: Date;

  /** How many times the invitation was sent again (each one made a new token) */
  @Column({ type: "int", unsigned: true, default: 0 })
  resend_count: number;

  /** When the token of the invitation was last made (the creation or the last resend) */
  @Column({ type: "datetime", nullable: true, default: null })
  last_sent_at: Date | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  invited_by: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  accepted_by: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  accepted_date: Date | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  revoked_by: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  revoked_date: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
