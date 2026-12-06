import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * One account of a login provider linked to one user (table oauth_identities).
 *
 * A user can have several (Google and GitHub...). The pair (provider, subject) is unique: the same
 * Google account can never be linked to two users. "subject" is the id the provider gives to the
 * person (the "sub" of OpenID Connect, the numeric id of GitHub): it never changes, the email can.
 */
@Entity("oauth_identities")
@Index("IDX_oauth_identities_provider_subject", ["provider", "subject"], { unique: true })
@Index("IDX_oauth_identities_user", ["user_id"])
@Index("IDX_oauth_identities_user_provider", ["user_id", "provider"], { unique: true })
export class OAuthIdentity {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** "google", "github", "linkedin" */
  @Column({ type: "varchar", length: 30 })
  provider: string;

  /** The id of the person at the provider */
  @Column({ type: "varchar", length: 255 })
  subject: string;

  /** The user of Tenshi (users.id) */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The email the provider gave at the last login (informative: the link is by subject) */
  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  email: string | null;

  /** Whether the provider said that email is verified */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  email_verified: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  last_login_at: Date | null;
}
