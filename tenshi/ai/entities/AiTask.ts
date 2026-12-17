import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * 3.1.24: a task written by a person (table ai_tasks): a saved request to the AI with a title. One of the company (scope
 * "space": its people see it, or only some roles) or one of a person (scope "person": only they see it, in the company
 * where they wrote it). The ones of the SaaS are in its code (tenshi/ai/tasks/AITasks.ts).
 */
@Entity("ai_tasks")
@Index("IDX_ai_tasks_space_scope", ["space", "scope", "user_id"])
export class AiTask {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** Where it is used: "org:<id>" (a company, an agency or a client workspace), or "platform" in single mode */
  @Column({ type: "varchar", length: 120 })
  space: string;

  /** "space" or "person" */
  @Column({ type: "varchar", length: 10 })
  scope: string;

  /** Whose it is (scope "person"); null for one of the company */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "varchar", length: 80 })
  title: string;

  @Column({ type: "varchar", length: 160, default: "" })
  description: string;

  /** What it asks the AI; what changes each time goes between brackets ("[customer]") */
  @Column({ type: "text" })
  text: string;

  /** What it uses to answer ({ sources, general, web, app }, JSON); null: what the person has in the chat */
  @Column({ type: "varchar", length: 120, nullable: true, default: null })
  uses: string | null;

  /** The codes of the roles that see it (JSON); null: everybody in the company */
  @Column({ type: "text", nullable: true, default: null })
  roles: string | null;

  /** An agency only: the client workspaces it still owns use it too */
  @Column({ type: "tinyint", width: 1, default: 0 })
  shared_with_clients: boolean;

  /** Who wrote it last (null once that person is erased) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  updated_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
