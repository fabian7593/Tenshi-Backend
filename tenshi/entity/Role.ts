import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A role of the application (table roles). users.role_code holds its code.
 *
 *  - level: nobody manages a role or a user of their level or higher, except the super admin
 *    (see tenshi/rbac/RoleGuard.ts). super_admin = 100, admin = 80, client = 10, the others 1..99;
 *  - system_key: "super_admin", "admin" or "client" for the system roles (they are never deleted;
 *    the super admin never loses a permission), null for the roles made by an administrator;
 *  - is_public: it can be chosen when registering (POST /auth/register with role_code);
 *  - is_default: the role of a new account that does not choose one (the client role at first);
 *  - organization_id: reserved for the roles of an organization (multi-tenant); null =
 *    a role of the whole application.
 */
@Entity("roles")
@Index("UQ_roles_scope_code", ["scope_key", "code"], { unique: true })
@Index("UQ_roles_system_key", ["system_key"], { unique: true })
@Index("IDX_roles_organization", ["organization_id"])
export class Role {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  code: string;

  @Column({ type: "varchar", length: 150 })
  name: string;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  description: string | null;

  /**
   * Which texts of Tenshi the role shows (tenshi/rbac/RoleTexts.ts): they read in the language of each person. null: somebody wrote the name
   * or the description (or made the role), and it comes as they wrote it
   */
  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  texts_key: string | null;

  @Column({ type: "int", unsigned: true, default: 10 })
  level: number;

  @Column({ type: "varchar", length: 30, nullable: true, default: null })
  system_key: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_public: boolean;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_default: boolean;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  /**
   * A2b (multi-tenant): an organization (its owner) may give this role to its members and in its
   * invitations. Only the super admin changes it; the seed marks client and owner. A role of the
   * platform (support, billing staff...) stays unmarked, so no organization can hand it out.
   */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_org_assignable: boolean;

  /**
   * Roles per company: a global template a company may copy and edit (the copy keeps the template code, has organization_id
   * and based_on). Only the super admin marks it.
   */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  org_editable: boolean;

  /** The code of the template a company's copy comes from; null for a template or a role of the company's own */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  based_on: string | null;

  /** Generated: the organization id, or '' for a global role (what makes "one code per company" unique) */
  @Column({ type: "varchar", length: 36, generatedType: "STORED", asExpression: "coalesce(`organization_id`,'')", insert: false, update: false, select: false })
  scope_key: string;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
