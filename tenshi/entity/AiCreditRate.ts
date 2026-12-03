import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { bigintAsNumber } from "tenshi/entity/Payment";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/**
 * What the tokens of a model cost in credits (table ai_credit_rates): credits per million
 * tokens of input, of output and (optional) of cached input. "*" in provider or model matches any;
 * the row "*" / "*" is the default of a model without its own rate (it cannot be deleted).
 */
@Entity("ai_credit_rates")
@Index("IDX_ai_credit_rates_provider_model", ["provider", "model"], { unique: true })
export class AiCreditRate {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** "openai", "anthropic", "fake"... or "*" */
  @Column({ type: "varchar", length: 50 })
  provider: string;

  /** The model as the provider reports it, or "*" */
  @Column({ type: "varchar", length: 150 })
  model: string;

  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  input_per_million: number;

  @Column({ type: "bigint", unsigned: true, transformer: bigintAsNumber })
  output_per_million: number;

  /** null = cached input tokens cost as normal input */
  @Column({ type: "bigint", unsigned: true, nullable: true, default: null, transformer: bigintAsNumber })
  cached_input_per_million: number | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
