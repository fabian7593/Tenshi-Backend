import { Entity, PrimaryColumn, Column } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * Phase 4: what a company decides about MCP (table mcp_organization_settings, module mcp, multi-tenant only).
 *
 *  - tokens_allowed: whether its people may connect their own AI (an MCP token). Off: no new token in the company,
 *    and the tokens it already has stop working until it is on again (they are not deleted).
 *
 * No row: the default, everything allowed. One row per company, read and written only for the active company of the
 * session (its owner and admins, the permission mcp.organization).
 */
@Entity("mcp_organization_settings")
export class McpOrganizationSetting {
  /** organizations.id */
  @PrimaryColumn({ type: "varchar", length: 36 })
  organization_id: string;

  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  tokens_allowed: boolean;

  /** Who changed it last (users.id) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  updated_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;
}
