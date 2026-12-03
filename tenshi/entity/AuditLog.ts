import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * One row of the audit trail (table audit_logs): who did what, to which entry, what changed, from
 * where and in which request.
 *
 * Written by the subscribers of tenshi/audit (they listen to the events of GenericService and of the
 * security flows). Sensitive values never reach this table: the fields of AUDIT.MASK_FIELDS
 * (passwords, tokens, secrets, two_factor_*) are stored as "***". Rows older than
 * AUDIT.RETENTION_DAYS are removed by a job. When an account is deleted its rows are kept with the
 * actor anonymized.
 */
@Entity("audit_logs")
@Index("IDX_audit_logs_created", ["created_date"])
@Index("IDX_audit_logs_actor", ["actor_id", "created_date"])
@Index("IDX_audit_logs_entity", ["entity", "entity_id"])
@Index("IDX_audit_logs_security", ["is_security", "created_date"])
export class AuditLog {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The user that did it (null: a public route, a job, the system) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  actor_id: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  actor_role: string | null;

  /** "entity.created", "user.logged_in", "user.login_failed", "oauth.linked"... (the event name) */
  @Column({ type: "varchar", length: 60 })
  action: string;

  /** The entity it touched ("User", "UnitDynamicCentral"...), null for actions without one */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  entity: string | null;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  entity_id: string | null;

  /** What changed, as JSON (masked), or the details of the action */
  @Column({ type: "text", nullable: true })
  changes: string | null;

  @Column({ type: "varchar", length: 45, nullable: true, default: null })
  ip_address: string | null;

  /** The X-Request-Id of the request */
  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  request_id: string | null;

  /** The id of the API key of the request (SERVER.API_KEYS; "main" for SECRET_API_KEY), never its value */
  @Column({ type: "varchar", length: 64, nullable: true, default: null })
  api_key_id: string | null;

  /**
   * 1 = a security event (login, revocation, role, 2FA, password, refund...): always written, even
   * with AUDIT.ENABLED=false, and kept for AUDIT.SECURITY_RETENTION_DAYS (see tenshi/audit)
   */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_security: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
