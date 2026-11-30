import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * A piece of a document of the RAG (table rag_chunks, module rag): what a search finds and
 * what an answer cites. The FULLTEXT index of content is the keyword search (any MariaDB/MySQL); with
 * the module embeddings on, each chunk also has a vector in embedding_vectors (source "rag_chunk").
 *
 * scope_key repeats the owner and the collection of its document, so a search filters the chunks
 * without a join: "<owner>/<collection>".
 */
@Entity("rag_chunks")
@Index("IDX_rag_chunks_document", ["document_id"])
@Index("IDX_rag_chunks_scope", ["tenant_id", "scope_key"])
@Index("FT_rag_chunks_content", ["content"], { fulltext: true })
export class RagChunk {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "int", unsigned: true })
  document_id: number;

  @Column({ type: "varchar", length: 210 })
  scope_key: string;

  /** Position of the chunk in its document (0, 1, 2...) */
  @Column({ type: "int", unsigned: true, default: 0 })
  chunk_index: number;

  @Column({ type: "text" })
  content: string;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
