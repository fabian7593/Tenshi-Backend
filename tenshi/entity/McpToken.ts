import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * A token of the MCP server of Tenshi (table mcp_tokens, module mcp): what an MCP client
 * (an AI assistant of the user) sends as "Authorization: Bearer tmcp_...". Only the SHA-256 of the
 * token is kept; the user sees the token once, when it is created.
 *
 *  - tools: JSON list of the tools the token may use (its scope); null = every tool the user may use.
 *    It never gives more than the permissions of the user, which are checked again at every call;
 *  - organization_id: multi-tenant, the organization the token works in (its membership is checked
 *    at every call); null in single mode;
 *  - a token stops working when it expires, when it is revoked, when the account is not active and
 *    when the user closes all its sessions (users.sessions_valid_after) after it was created.
 */
@Entity("mcp_tokens")
@Index("UQ_mcp_tokens_hash", ["token_hash"], { unique: true })
@Index("IDX_mcp_tokens_user", ["user_id"])
export class McpToken {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The owner (users.id) */
  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** Multi-tenant: the organization it works in */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  organization_id: string | null;

  /** A name the user gives it ("My assistant") */
  @Column({ type: "varchar", length: 100 })
  name: string;

  /** SHA-256 (hex) of the token */
  @Column({ type: "char", length: 64 })
  token_hash: string;

  /** The start of the token, to recognize it in a list ("tmcp_Ab3d") */
  @Column({ type: "varchar", length: 20 })
  token_prefix: string;

  /** JSON list of tool names, or null for every tool the user may use */
  @Column({ type: "text", nullable: true, default: null })
  tools: string | null;

  @Column({ type: "datetime" })
  expires_at: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  last_used_at: Date | null;

  /** Phase 4: where it was last used, the name the MCP client gave when it connected ("claude-ai", "cursor") */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  last_client: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  revoked_date: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;
}
