import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A person of an agency assigned to one client workspace (table organization_client_assignments, 2.1l.2). It only matters for the rules
 * whose scope is "assigned". Not a tenant entity: every query names the agency or the workspace itself. A removed assignment stays as
 * is_deleted = 1 and is brought back when the person is assigned again.
 */
@Entity("organization_client_assignments")
@Index("UQ_client_assignments_pair", ["client_id", "user_id"], { unique: true })
@Index("IDX_client_assignments_agency", ["agency_id", "user_id"])
export class OrganizationClientAssignment {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 36 })
  agency_id: string;

  /** The client workspace (an organization whose parent_id is agency_id) */
  @Column({ type: "varchar", length: 36 })
  client_id: string;

  /** The person (a member of the agency) */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  assigned_by: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
