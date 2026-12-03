import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A permission of the catalog (table permissions): "module.action" ("payment.update",
 * "role.manage") or a screen or menu of the front end ("ui.audit").
 *
 * The modules declare them in defineModule (permissions); they are seeded at every start
 * (tenshi/rbac/RbacSeeder.ts). The ones brought in by npm run roles:import have the module "imported".
 * is_scoped = the permission can be given only for the rows of the user (scope "own").
 */
@Entity("permissions")
@Index("UQ_permissions_code", ["code"], { unique: true })
export class Permission {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 150 })
  code: string;

  /** The module that declares it ("payments"), */
  @Column({ type: "varchar", length: 60 })
  module: string;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  description: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_scoped: boolean;

  /** Where it reaches (multi-tenant): "platform" or "organization" (see ModulePermission.scope) */
  @Column({ type: "varchar", length: 20, default: "platform" })
  scope: "platform" | "organization";

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
