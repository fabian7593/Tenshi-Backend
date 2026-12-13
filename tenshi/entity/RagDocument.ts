import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

/** The states of a document: waiting in the queue, being split and indexed, ready, or failed. */
export type RagDocumentStatus = "queued" | "indexing" | "indexed" | "failed";

/**
 * A document of the RAG (table rag_documents, module rag). Made with npm run tenshi
 * generate module RagDocument, then adapted. Its text is kept here; its chunks (rag_chunks) are what the
 * searches read. A new text for the same source gets a new revision, and a job of the queue
 * (rag.ingest) splits and indexes it again.
 *
 * document_key is the sha256 of (organization, space, collection, source): one document per source
 * and scope, also in single mode (a UNIQUE index of nullable columns would not stop a duplicate). The
 * same source again is a new version of the same document (3.1.8: rag_document_versions keeps who and when).
 */
@Entity("rag_documents")
@Index("IDX_rag_documents_key", ["document_key"], { unique: true })
@Index("IDX_rag_documents_owner", ["user_id", "collection"])
@Index("IDX_rag_documents_space", ["space", "collection"])
@Index("IDX_rag_documents_tenant", ["tenant_id"])
export class RagDocument {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "char", length: 64 })
  document_key: string;

  /** The organization the row belongs to (multi-tenant: GenericRepository fills and filters it) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  /** Who added its current version (null = the system, or a person whose account was deleted) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  /**
   * 3.1.8: whose source it is, the same owner as the wallet of credits (tenshi/ai/rag/RagSpace.ts): a person (its id),
   * an organization ("org:<id>") or "*" (the system). Its chunks are searched with the scope "<space>/<collection>".
   */
  @Column({ type: "varchar", length: 120, default: "*" })
  space: string;

  /** A group of documents ("default", "manuals"...): a question searches one collection */
  @Column({ type: "varchar", length: 100, default: "default" })
  collection: string;

  /** Where the text came from (a file name, a URL, a title): shown in the citations */
  @Column({ type: "varchar", length: 350 })
  source: string;

  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  title: string | null;

  @Column({ type: "mediumtext" })
  content: string;

  /** The sha256 of the content: the same text again is not indexed again */
  @Column({ type: "char", length: 64 })
  content_hash: string;

  @Column({ type: "int", unsigned: true, default: 0 })
  char_count: number;

  @Column({ type: "int", unsigned: true, default: 0 })
  chunk_count: number;

  /** Grows with every new text: a job of an older revision does nothing */
  @Column({ type: "int", unsigned: true, default: 1 })
  revision: number;

  @Column({ type: "varchar", length: 20, default: "queued" })
  status: RagDocumentStatus;

  @Column({ type: "varchar", length: 300, nullable: true, default: null })
  error_message: string | null;

  /** 3.1.8: an agency shares it, read only, with the client workspaces it still owns */
  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  shared_with_clients: boolean;

  /** The text extraction it came from, if any */
  @Column({ type: "int", unsigned: true, nullable: true, default: null })
  extraction_id: number | null;

  @Column({ type: "datetime", nullable: true, default: null })
  indexed_date: Date | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP", onUpdate: "CURRENT_TIMESTAMP" })
  updated_date: Date;
}
