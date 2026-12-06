import { Entity, PrimaryColumn, Column, Index } from "typeorm";

/** What a support visit may do: read = it sees what the owner sees and changes nothing; write = it acts like the owner (not transfer, not close). */
export type SupportMode = "read" | "write";

/**
 * One visit of the platform super admin to a company ("enter as support"; table organization_support_visits). It is not a
 * membership: nobody is added to the company. The row is the history the company can read (GET /organization/support_visits)
 * and the proof the token of the visit points to (its id is the claim "sup.v"). Rows are never deleted.
 */
@Entity("organization_support_visits")
@Index("IDX_support_visits_organization", ["organization_id", "started_at"])
@Index("IDX_support_visits_user", ["user_id", "ended_at"])
export class OrganizationSupportVisit {
  /** A random UUID */
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  @Column({ type: "varchar", length: 36 })
  organization_id: string;

  /** The super admin that entered */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** Why the super admin entered (3 to 500 characters) */
  @Column({ type: "varchar", length: 500 })
  reason: string;

  /** The access the visit had: TENANCY.SUPPORT_ACCESS when it started */
  @Column({ type: "enum", enum: ["read", "write"] })
  mode: SupportMode;

  @Column({ type: "datetime" })
  started_at: Date;

  /** When the visit ends by itself (TENANCY.SUPPORT_SESSION_MINUTES after it started) */
  @Column({ type: "datetime" })
  ends_at: Date;

  /** When the visit really ended (ended by hand, by a new visit, by switching company or by its time); null while it is open */
  @Column({ type: "datetime", nullable: true, default: null })
  ended_at: Date | null;

  /** The id of the user session the visit runs in */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  session_id: string | null;
}
