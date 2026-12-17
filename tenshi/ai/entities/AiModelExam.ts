import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * 3.1.23: one exam of a model that works as an agent (table ai_model_exams, tenshi/ai/agents/exam). The last finished one of
 * a provider, a model and a version of the exam says whether the model may work in the app. It is of the platform.
 */
@Entity("ai_model_exams")
@Index("IDX_ai_model_exams_model", ["provider", "model", "id"])
export class AiModelExam {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 50 })
  provider: string;

  @Column({ type: "varchar", length: 150 })
  model: string;

  /** The version of the tasks (EXAM_VERSION): a new one examines the model again */
  @Column({ type: "int", unsigned: true })
  version: number;

  /** queued, running, done or error (the provider did not answer: it says nothing of the model) */
  @Column({ type: "varchar", length: 10 })
  status: string;

  @Column({ type: "decimal", precision: 5, scale: 1, default: 0 })
  percent: string;

  @Column({ type: "int", unsigned: true, default: 0 })
  passed: number;

  /** How many times a task was asked so far, of [total] */
  @Column({ type: "int", unsigned: true, default: 0 })
  done: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  total: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  safety_failures: number;

  /** The model does not know how to use tools */
  @Column({ type: "tinyint", width: 1, default: 0, transformer: booleanTinyint })
  no_tools: boolean;

  /** The result by skill and the tasks it failed (JSON) */
  @Column({ type: "mediumtext", nullable: true, default: null })
  details: string | null;

  @Column({ type: "int", unsigned: true, default: 0 })
  input_tokens: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  output_tokens: number;

  @Column({ type: "varchar", length: 500, nullable: true, default: null })
  error_message: string | null;

  /** Who asked for it; null: the server by itself, or npm run ai:exam */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  started_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  updated_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  finished_date: Date | null;
}
