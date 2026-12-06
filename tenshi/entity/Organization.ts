import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * The state of an organization: suspended = the platform stopped it (nobody of it can enter, its sessions ended, its billing is
 * paused) until it is reactivated; closed = nobody can enter it any more (its data stays).
 */
export type OrganizationStatus = "active" | "suspended" | "closed";

/**
 * An organization (multi-tenant,; table organizations): the tenant whose rows the tenant
 * entities keep apart. Its members are in organization_members; closing it ends their sessions in
 * it and keeps every row (nothing is deleted).
 */
@Entity("organizations")
@Index("IDX_organizations_status", ["status"])
@Index("IDX_organizations_closing_at", ["status", "closing_at"])
export class Organization {
  /** A random UUID (the claim "org" of the tokens) */
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  @Column({ type: "varchar", length: 150 })
  name: string;

  @Column({ type: "enum", enum: ["active", "suspended", "closed"], default: "active" })
  status: OrganizationStatus;

  /** Who created it (its first owner) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  created_by: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  closed_date: Date | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  closed_by: string | null;

  /** The platform console: when the company was suspended (null: it is not); the audit keeps the history */
  @Column({ type: "datetime", nullable: true, default: null })
  suspended_at: Date | null;

  /** The platform console: why it was suspended (the owner of the company can read it) */
  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  suspended_reason: string | null;

  /** The platform console: the super admin that suspended it */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  suspended_by: string | null;

  /** B7: the day the closing is scheduled for (the end of the paid period); null = no closing scheduled. A job closes it. */
  @Column({ type: "datetime", nullable: true, default: null })
  closing_at: Date | null;

  /** B7: who asked for the scheduled closing */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  closing_requested_by: string | null;

  /** B7: the subscription whose cancel at the end of the period the closing set (so undoing it can resume it); null = none */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  closing_subscription_id: number | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
