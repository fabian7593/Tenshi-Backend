import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";

/**
 * 3.1.8: one version of a source of the RAG (table rag_document_versions, module rag): a new text for the same
 * source is a new revision of its document, and this row says who added it and when. Only the current version
 * is searched and only its text is kept (rag_documents.content): an old version keeps its facts, never its text.
 */
@Entity("rag_document_versions")
@Index("IDX_rag_document_versions_document", ["document_id", "revision"], { unique: true })
@Index("IDX_rag_document_versions_tenant", ["tenant_id"])
export class RagDocumentVersion {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  /** The organization the row belongs to (multi-tenant: GenericRepository fills and filters it) */
  @Column({ type: "varchar", length: 36, nullable: true, default: null })
  tenant_id: string | null;

  @Column({ type: "int", unsigned: true })
  document_id: number;

  @Column({ type: "int", unsigned: true })
  revision: number;

  @Column({ type: "varchar", length: 250, nullable: true, default: null })
  title: string | null;

  /** The sha256 of its text */
  @Column({ type: "char", length: 64 })
  content_hash: string;

  @Column({ type: "int", unsigned: true, default: 0 })
  char_count: number;

  /** Who added it (null = the system, or a person whose account was deleted) */
  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  uploaded_by: string | null;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;
}
