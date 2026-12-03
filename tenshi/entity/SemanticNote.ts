/*
    Entity of the sample semantic module: a note with its embedding vector.
*/
// tenshi/entity/SemanticNote.ts
import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { vectorTransformer } from "@TenshiJS/persistance/Vector/VectorSupport";
import { booleanTinyint } from "tenshi/entity/booleanTinyint";

const vectorConfig = ConfigManager.getInstance().getConfig().VECTOR;

/**
 * Sample of semantic search (optional: the module semantic, MariaDB 11.7+). A note with the embedding of
 * its text; the application computes the embedding with the model it wants and sends the numbers.
 *
 * The table and its vector index come from tenshi/migrations/vector (the index is declared with
 * synchronize: false so TypeORM never drops it). The embedding is not selected by default.
 */
@Entity("semantic_notes")
@Index("idx_semantic_notes_embedding", ["embedding"], { synchronize: false } as any)
export class SemanticNote {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 200 })
  title: string;

  @Column({ type: "text" })
  content: string;

  @Column({ type: "varchar", length: 100, nullable: true, default: null })
  user_id: string | null;

  @Column({ type: "tinyint", default: 0, transformer: booleanTinyint })
  is_deleted: boolean;

  @Column({ type: "datetime", default: () => "CURRENT_TIMESTAMP" })
  created_date: Date;

  @Column({ type: "vector", length: vectorConfig.DIMENSIONS, transformer: vectorTransformer, select: false })
  embedding: number[];
}
