import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * 3.1.17: the instructions the chat follows besides its own (table ai_instructions). One row of a space (scope
 * "space", subject: the key of the space, "org:<id>") or of a person (scope "person", subject: the id of the user).
 * No row: no instructions. Empty text deletes the row.
 */
@Entity("ai_instructions")
@Index("IDX_ai_instructions_scope_subject", ["scope", "subject"], { unique: true })
export class AiInstruction {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** "space" (a company, an agency or a client workspace) or "person" */
  @Column({ type: "varchar", length: 10 })
  scope: string;

  /** The key of the space ("org:<id>") or the id of the person */
  @Column({ type: "varchar", length: 120 })
  subject: string;

  @Column({ type: "text" })
  text: string;

  /** An agency only: its client workspaces (the ones it still owns) follow them too, read only */
  @Column({ type: "tinyint", width: 1, default: 0 })
  shared_with_clients: boolean;

  /** Who wrote them last (null once that person is erased) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  updated_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
