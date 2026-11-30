import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * A tenant entity used only by the multi-tenant tests (; table tenshi_test_tenant_notes):
 * its rows belong to one organization (tenant_id), filled and filtered by GenericRepository.
 */
@Entity("tenshi_test_tenant_notes")
@Index("IDX_tenshi_test_tenant_notes_tenant", ["tenant_id"])
export class TestTenantNote {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  code: string;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "tinyint", default: 0 })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
