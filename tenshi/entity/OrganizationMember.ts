import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The state of a membership: only an active one lets the user enter the organization. */
export type MemberStatus = "active" | "suspended" | "removed";

/**
 * A user in an organization (multi-tenant,; table organization_members), with its role
 * there (role_code: a role of the table roles) and its state. One row per user and organization: a
 * member removed and added again gets its row back. A tenant entity: its organization_id is the
 * tenant column, so the generic routes only see the members of the organization of the request.
 */
@Entity("organization_members")
@Index("UQ_organization_members_user", ["organization_id", "user_id"], { unique: true })
@Index("IDX_organization_members_user", ["user_id", "status"])
@Index("IDX_organization_members_role", ["organization_id", "role_code", "status"])
export class OrganizationMember {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 36 })
  organization_id: string;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The role of the user in this organization (the effective role of its tokens there) */
  @Column({ type: "varchar", length: 100 })
  role_code: string;

  @Column({ type: "enum", enum: ["active", "suspended", "removed"], default: "active" })
  status: MemberStatus;

  /**
   * 2.1p: why a suspended member is suspended: "plan_limit" (the plan of the company shrank: it comes back by itself when the plan grows);
   * null = by hand (only a person brings it back) or not suspended.
   */
  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  suspended_reason: string | null;

  /** 2.1p: when it was suspended (the newest suspended by the plan come back first); null = not suspended */
  @Column({ type: "datetime", nullable: true, default: null })
  suspended_at: Date | null;

  /** Who added or invited the user */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  added_by: string | null;

  /** The last time the user entered this organization (the login chooses the newest one) */
  @Column({ type: "datetime", nullable: true, default: null })
  last_used_at: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
