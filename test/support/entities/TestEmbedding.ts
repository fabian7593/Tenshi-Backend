import { Entity, PrimaryGeneratedColumn, Column, Index } from "typeorm";
import { vectorTransformer } from "@TenshiJS/persistance/Vector/VectorSupport";

export const TEST_EMBEDDING_DIMENSIONS = 8;

/**
 * A test entity with a vector column (table tenshi_test_embeddings, MariaDB 11.7+ only): its
 * vector index (cosine, M=16) comes from the test migration.
 */
@Entity("tenshi_test_embeddings")
@Index("idx_tenshi_test_embeddings_embedding", ["embedding"], { synchronize: false } as any)
export class TestEmbedding {
  @PrimaryGeneratedColumn({ type: "int", unsigned: true })
  id: number;

  @Column({ type: "varchar", length: 100 })
  label: string;

  @Column({ type: "varchar", length: 50, nullable: true, default: null })
  owner: string | null;

  @Column({ type: "tinyint", default: 0 })
  is_deleted: boolean;

  @Column({ type: "vector", length: TEST_EMBEDDING_DIMENSIONS, transformer: vectorTransformer, select: false })
  embedding: number[];
}
