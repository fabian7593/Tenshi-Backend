import { Entity, PrimaryGeneratedColumn, Column } from "typeorm";

/**
 * A generic entity used only by the integration and e2e tests (table tenshi_test_items):
 * an owner (user_id), a tenant and a logical delete flag, to exercise scoped mutations.
 */
@Entity("tenshi_test_items")
export class TestItem {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100, unique: true })
  code: string;

  @Column({ type: "varchar", length: 200 })
  name: string;

  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  tenant: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "tinyint", default: 0 })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;
}

/** An entity without is_deleted, to check the logical delete guard. */
@Entity("tenshi_test_plain_items")
export class TestPlainItem {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  code: string;
}
