import { Entity, PrimaryColumn, Column, Index } from "typeorm";

/** Who may own a row of a permission: only the rows of the user ("own") or every row ("all"). */
export type PermissionScope = "own" | "all";

/**
 * A permission given to a role (table role_permissions), with its scope.
 * The super admin has every permission without rows here (it can never lose one).
 */
@Entity("role_permissions")
@Index("IDX_role_permissions_permission", ["permission_id"])
export class RolePermission {
  @PrimaryColumn({ type: "int", unsigned: true })
  role_id: number;

  @PrimaryColumn({ type: "int", unsigned: true })
  permission_id: number;

  @Column({ type: "enum", enum: ["own", "all"], default: "all" })
  scope: PermissionScope;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
