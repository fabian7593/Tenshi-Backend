import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The states of a version: a draft is edited; a published one never changes (a new version replaces it). */
export const PROMPT_VERSION_STATES = ["draft", "published", "archived"] as const;
export type PromptVersionStatus = typeof PROMPT_VERSION_STATES[number];

/** Where a version came from: the admin routes, or a seed file of the project. */
export type PromptVersionSource = "admin" | "seed";

/**
 * One version of a prompt (table ai_prompt_versions, module prompts): its template (a text
 * with {{variables}}), the model and temperature it was written for, the JSON schema of its answer,
 * notes, its state and who published it.
 *
 * A published version is NEVER edited: to change a prompt, create a new version and publish it.
 * content_hash is the SHA-256 of what makes the version (template, model, temperature, schema): the
 * seeds find a file they already wrote with it, and the registry refuses a version whose row was
 * changed by hand afterwards (OWASP LLM04, poisoning).
 */
@Entity("ai_prompt_versions")
@Index("IDX_ai_prompt_versions_prompt_version", ["prompt_id", "version"], { unique: true })
@Index("IDX_ai_prompt_versions_prompt_hash", ["prompt_id", "content_hash"])
export class AiPromptVersion {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** ai_prompts.id */
  @Column({ type: "int", unsigned: true })
  prompt_id: number;

  /** 1, 2, 3... in the order they were created */
  @Column({ type: "int", unsigned: true })
  version: number;

  @Column({ type: "mediumtext" })
  template: string;

  /** JSON: the variables of the template [{ name, raw }] */
  @Column({ type: "text" })
  variables: string;

  /** The model it was written for (null: the model of the AI profile of the call) */
  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  model: string | null;

  /** null: the temperature of the AI profile of the call */
  @Column({ type: "decimal", precision: 4, scale: 2, nullable: true, default: null, transformer: {
    to: (value: unknown) => value,
    from: (value: unknown) => (value === null || value === undefined ? null : Number(value)),
  } })
  temperature: number | null;

  /** JSON schema of the answer (structured output), as JSON text; null: free text */
  @Column({ type: "mediumtext", nullable: true, default: null })
  output_schema: string | null;

  @Column({ type: "text", nullable: true, default: null })
  notes: string | null;

  /** draft, published or archived */
  @Column({ type: "varchar", length: 20, default: "draft" })
  status: PromptVersionStatus;

  /** admin or seed */
  @Column({ type: "varchar", length: 20, default: "admin" })
  source: PromptVersionSource;

  /** SHA-256 (hex) of the template, model, temperature and schema */
  @Column({ type: "char", length: 64 })
  content_hash: string;

  /** The user who created it (null: a seed file) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  created_by: string | null;

  /** The user who published it (null: a seed file, or not published) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  published_by: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  published_date: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", nullable: true, default: null })
  updated_date: Date | null;
}
