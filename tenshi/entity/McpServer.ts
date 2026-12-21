import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * An external MCP server of the allowlist (table mcp_servers, module mcp,; made with
 * npm run tenshi generate module McpServer, then adapted). Tenshi, as an MCP client, connects ONLY to
 * the active servers of this table, and only calls the tools each one allows.
 *
 *  - name: the short name of the server ("github"); the tools reach the model as "<name>__<tool>";
 *  - auth_type: "none", "bearer" (Authorization: Bearer <secret>) or "header" (auth_header: <secret>);
 *    the secret is stored encrypted (SecretBox with MCP.ENCRYPTION_KEY) and the API never answers it;
 *  - tools: JSON list of the allowed tools, [{ "name": "search", "approval": false }]: approval = a
 *    person approves every call first (the run of agents pauses);
 *  - tool_definitions: JSON list of what the server said of those tools the last time it was synced
 *    (POST /mcp/servers/:id/sync): name, description and input schema, checked and cleaned. The model
 *    receives these definitions, never the ones the server says later (a server cannot change a
 *    description that was already reviewed).
 *
 * A server of the platform (not of one organization), like the plans and the prompts.
 */
@Entity("mcp_servers")
@Index("UQ_mcp_servers_name", ["name"], { unique: true })
export class McpServer {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Lowercase letters, digits and "_" (at most 20): it never changes */
  @Column({ type: "varchar", length: 20 })
  name: string;

  /** The Streamable HTTP endpoint of the server (https in production) */
  @Column({ type: "varchar", length: 2000 })
  url: string;

  @Column({ type: "text", nullable: true, default: null })
  description: string | null;

  /** none, bearer or header */
  @Column({ type: "varchar", length: 20, default: "none" })
  auth_type: string;

  /** The header of auth_type "header" ("X-Api-Key") */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  auth_header: string | null;

  /** The secret of the authentication, encrypted ("v1.<iv>.<tag>.<data>"); null for auth_type none */
  @Column({ type: "text", nullable: true, default: null })
  credentials_encrypted: string | null;

  /** JSON list of the allowed tools: [{ name, approval }] */
  @Column({ type: "text" })
  tools: string;

  /** JSON list of the definitions of the allowed tools, as the last sync read them (null: never synced) */
  @Column({ type: "mediumtext", nullable: true, default: null })
  tool_definitions: string | null;

  /**
   * Phase 4: JSON list of every tool the server offered at the last sync, [{ name, description, refused }], so the
   * admin chooses among them; only the allowed ones get their definition (tool_definitions)
   */
  @Column({ type: "mediumtext", nullable: true, default: null })
  remote_tools: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  synced_date: Date | null;

  /** The most one call may take (never more than MCP.CLIENT.TIMEOUT_MS) */
  @Column({ type: "int", unsigned: true, default: 15000 })
  timeout_ms: number;

  @Column({ type: "tinyint", default: 1, transformer: booleanTinyint })
  is_active: boolean;

  /** The admin who registered it */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;
}
