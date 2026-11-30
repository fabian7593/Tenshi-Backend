import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * The states of a model of the embeddings:
 *   indexing     the active model, while its job embeds what has no vector of it yet
 *   active       the active model, every item has its vector
 *   superseded   the configuration uses another model (its vectors are deleted when the new one ends)
 *   failed       its job gave up (the error says why; POST /embeddings/reindex tries again)
 */
export type EmbeddingModelStatus = "indexing" | "active" | "superseded" | "failed";

/**
 * The models the embeddings have used (table embedding_models, module embeddings), with the
 * progress of their re-indexing (GET /embeddings/status). Shared by every organization: the model is
 * a setting of the server. generation grows with every new re-indexing of the same model.
 */
@Entity("embedding_models")
@Index("IDX_embedding_models_model", ["model"], { unique: true })
export class EmbeddingModel {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 200 })
  model: string;

  /** "local", "ai" or "fake" */
  @Column({ type: "varchar", length: 20 })
  provider: string;

  /** Known after its first vector */
  @Column({ type: "smallint", unsigned: true, nullable: true, default: null })
  dimensions: number | null;

  @Column({ type: "varchar", length: 20, default: "indexing" })
  status: EmbeddingModelStatus;

  @Column({ type: "int", unsigned: true, default: 1 })
  generation: number;

  /** Items of every source when the re-indexing started, and how many are done */
  @Column({ type: "int", unsigned: true, default: 0 })
  total: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  done: number;

  /** Where the job goes on after a restart: the source and the last id done */
  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  cursor_source: string | null;

  @Column({ type: "int", unsigned: true, default: 0 })
  cursor_id: number;

  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  error_message: string | null;

  @Column({ type: "datetime", nullable: true, default: null })
  started_date: Date | null;

  @Column({ type: "datetime", nullable: true, default: null })
  finished_date: Date | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
