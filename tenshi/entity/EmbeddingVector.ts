import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * One vector of the module embeddings (table embedding_vectors): the embedding of one item
 * of a source ("rag_chunk" = a chunk of the RAG; an application registers its own sources).
 *
 * Every vector keeps its model and its dimensions: vectors of two models are never compared. The
 * numbers are the binary form of the VECTOR type of MariaDB (float32, little endian) in a BLOB, so a
 * new model with other dimensions fits in the same table; the searches read only the active model
 * and its dimensions with VEC_DISTANCE_COSINE (MariaDB 11.7+, module vector).
 */
@Entity("embedding_vectors")
@Index("IDX_embedding_vectors_item", ["source", "source_id", "model"], { unique: true })
@Index("IDX_embedding_vectors_scope", ["source", "model", "scope_key"])
@Index("IDX_embedding_vectors_tenant", ["tenant_id"])
export class EmbeddingVector {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** What was embedded: "rag_chunk", or a source of the application */
  @Column({ type: "varchar", length: 50 })
  source: string;

  /** The id of the item in its source */
  @Column({ type: "varchar", length: 64 })
  source_id: string;

  /** The group a search reads ("<owner>/<collection>" for the RAG) */
  @Column({ type: "varchar", length: 210 })
  scope_key: string;

  /** The model that made it ("local:<model>", "ai:<provider>/<model>", "fake:hashing-384") */
  @Column({ type: "varchar", length: 200 })
  model: string;

  @Column({ type: "smallint", unsigned: true })
  dimensions: number;

  @Column({ type: "blob", select: false })
  embedding: Buffer;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
