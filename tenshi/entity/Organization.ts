import { Entity, PrimaryColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The state of an organization: closed = nobody can enter it any more (its data stays). */
export type OrganizationStatus = "active" | "closed";

/**
 * An organization (multi-tenant,; table organizations): the tenant whose rows the tenant
 * entities keep apart. Its members are in organization_members; closing it ends their sessions in
 * it and keeps every row (nothing is deleted).
 */
@Entity("organizations")
@Index("IDX_organizations_status", ["status"])
export class Organization {
  /** A random UUID (the claim "org" of the tokens) */
  @PrimaryColumn({ type: "varchar", length: 36 })
  id: string;

  @Column({ type: "varchar", length: 150 })
  name: string;

  @Column({ type: "enum", enum: ["active", "closed"], default: "active" })
  status: OrganizationStatus;

  /** Who created it (its first owner) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  created_by: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  closed_date: Date | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  closed_by: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
