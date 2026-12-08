import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** How far a rule of an agency reaches: every client workspace, or only the ones assigned to the person. */
export type AgencyRuleScope = "all" | "assigned";

/**
 * One access rule of an agency (table organization_agency_rules, 2.1l.2): "a member of the agency with the role agency_role_code enters
 * the client workspaces with the role client_role_code". The effective role of a person in a workspace is worked out from these rules
 * when they enter (nothing is copied into organization_members), so removing the person from the agency, or removing the rule, takes the
 * access away at once. Not a tenant entity: every query names the agency itself. A removed rule stays as is_deleted = 1 (history).
 */
@Entity("organization_agency_rules")
@Index("UQ_agency_rules_role", ["agency_id", "agency_role_code"], { unique: true })
export class OrganizationAgencyRule {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The agency (an organization with no parent) the rule belongs to */
  @Column({ type: "varchar", length: 36 })
  agency_id: string;

  /** The role inside the agency this rule is for */
  @Column({ type: "varchar", length: 100 })
  agency_role_code: string;

  /** The role the person gets inside a client workspace (never the owner role) */
  @Column({ type: "varchar", length: 100 })
  client_role_code: string;

  @Column({ type: "enum", enum: ["all", "assigned"], default: "assigned" })
  scope: AgencyRuleScope;

  /** Who made or last changed the rule */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  updated_by: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
