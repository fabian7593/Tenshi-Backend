import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The states of an extraction: waiting in the queue, running, done or failed. */
export type TextExtractionStatus = "queued" | "running" | "completed" | "failed";

/**
 * The text of a PDF or DOCX (table text_extractions): a job of the queue reads the file and
 * keeps its text here, ready to be indexed by the RAG (tenshi/ai/rag).
 */
@Entity("text_extractions")
@Index("IDX_text_extractions_owner", ["owner_id", "status"])
@Index("IDX_text_extractions_tenant", ["tenant_id"])
export class TextExtraction {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  owner_id: string;

  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "varchar", length: 100 })
  user_id: string;

  /** The key of the file in the storage */
  @Column({ type: "varchar", length: 500 })
  source_key: string;

  /** A name for the text (the file name): the "source" of the RAG chunks */
  @Column({ type: "varchar", length: 350 })
  source_name: string;

  /** "pdf" or "docx" */
  @Column({ type: "varchar", length: 10 })
  kind: string;

  @Column({ type: "varchar", length: 20, default: "queued" })
  status: TextExtractionStatus;

  @Column({ type: "int", unsigned: true, default: 0 })
  page_count: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  char_count: number;

  /** true when the text was cut at UPLOADS.EXTRACT_MAX_CHARS */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  truncated: boolean;

  @Column({ type: "longtext", nullable: true, default: null })
  text: string | null;

  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  error_message: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
