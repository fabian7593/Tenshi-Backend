import { MigrationInterface, QueryRunner } from "typeorm";
import ConfigManager from "tenshi/config/ConfigManager";
import { assertMySqlFamily, vectorColumnDefinition, vectorIndexDefinition } from "tenshi/persistance/MigrationHelpers";

/**
 * The chunks of retrieval-augmented generation (tenshi/ai/entities/AiChunk.ts), loaded only with
 * the module vector (MODULES.vector, MariaDB 11.7+): the text of each chunk and its embedding of VECTOR.DIMENSIONS
 * numbers, with a vector index (VECTOR.DISTANCE, VECTOR.M).
 *
 * The dimensions are fixed when the table is created: to change the embedding model later, write a
 * new migration (a new column or table) and ingest the documents again.
 */
export class AiChunks1795478400500 implements MigrationInterface {
    name = "AiChunks1795478400500";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        const vector = ConfigManager.getInstance().getConfig().VECTOR;

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `ai_chunks` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NULL, " +
            "`collection` varchar(100) NOT NULL DEFAULT 'default', " +
            "`source` varchar(250) NOT NULL, " +
            "`chunk_index` int UNSIGNED NOT NULL DEFAULT '0', " +
            "`content` text NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            vectorColumnDefinition("embedding", vector.DIMENSIONS) + ", " +
            "INDEX `IDX_ai_chunks_owner` (`user_id`, `collection`), " +
            vectorIndexDefinition({ table: "ai_chunks", column: "embedding", indexName: "idx_ai_chunks_embedding",
                                    distance: vector.DISTANCE, m: vector.M }) + ", " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `ai_chunks`");
    }
}
