import { Entity, PrimaryGeneratedColumn, Column, Index, ValueTransformer } from "typeorm";

/** DECIMAL columns come back as text from the driver: numbers in the entity. */
export const decimalTransformer: ValueTransformer = {
  to: (value: unknown) => value,
  from: (value: unknown) => (value === null || value === undefined ? value : Number(value)),
};

/**
 * One call to an AI provider (table ai_usage): who, in which organization, what for, which model,
 * tokens, credits, cost and latency.
 * Never the prompt nor the answer: only numbers and names, so the table can be kept and shared
 * for billing and monitoring without exposing what the users wrote.
 */
@Entity("ai_usage")
@Index("IDX_ai_usage_user_created", ["user_id", "created_date"])
@Index("IDX_ai_usage_run", ["run_id"])
@Index("IDX_ai_usage_prompt", ["prompt_key", "prompt_version"])
@Index("IDX_ai_usage_organization_created", ["organization_id", "created_date"])
export class AiUsage {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The user of the request (null for jobs and system calls) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  /** The active organization of the call (multi-tenant); null in single mode and for system calls */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  organization_id: string | null;

  /** What the call was for ("chat", "rag:ask", "agent:draft"...), chosen by the caller */
  @Column({ type: "varchar", length: 100 })
  purpose: string;

  /** "chat" or "embed" */
  @Column({ type: "varchar", length: 20 })
  operation: string;

  @Column({ type: "varchar", length: 50 })
  provider: string;

  @Column({ type: "varchar", length: 150 })
  model: string;

  /** The profile of the configuration used ("default", "fast"...) */
  @Column({ type: "varchar", length: 50 })
  profile: string;

  /** 3.1.4: the level of AI of the call ("standard", "advanced"); null when the call named a profile itself */
  @Column({ type: "varchar", length: 20, nullable: true, default: null })
  tier: string | null;

  @Column({ type: "int", unsigned: true, default: 0 })
  input_tokens: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  output_tokens: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  total_tokens: number;

  /** US dollars, from AI.PRICES (0 for local models and unknown prices) */
  @Column({ type: "decimal", precision: 14, scale: 6, transformer: decimalTransformer })
  cost_usd: number;

  /** The credits the call was charged (module credits); 0 when it was free or the module is off */
  @Column({ type: "int", unsigned: true, default: 0 })
  credits: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  latency_ms: number;

  /** "ok" or "error" */
  @Column({ type: "varchar", length: 20 })
  status: string;

  /** The AIError code when the call failed ("timeout", "unavailable"...) */
  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  error_code: string | null;

  /** The agent run the call belonged to (ai_runs.id), when there is one */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  run_id: string | null;

  /** The prompt of the registry the call used ("support.reply"), when it used one */
  @Column({ type: "varchar", length: 150, nullable: true, default: null })
  prompt_key: string | null;

  /** Its version (0 = the seed file, read without the module prompts) */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  prompt_version: number | null;

  /** What the guardrails did ("sensitive_data:redacted,output_handling:removed"); never the text */
  @Column({ type: "varchar", length: 255, nullable: true, default: null })
  guardrails: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
