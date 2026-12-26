import { MigrationInterface, QueryRunner } from "typeorm";
import { vectorColumnDefinition, vectorIndexDefinition } from "@TenshiJS/persistance/MigrationHelpers";
import { detectVectorSupport } from "@TenshiJS/persistance/Vector/VectorSupport";
import { TEST_EMBEDDING_DIMENSIONS } from "../entities/TestEmbedding";

/**
 * Tables of the test entities (test/support/entities), only in the test databases: the integration
 * and e2e suites build their schema with the migrations, like a real deployment.
 * The vector table is created only when the server supports vectors (MariaDB 11.7+, or PostgreSQL with pgvector).
 */
export class TestTables1795478400900 implements MigrationInterface {
    name = "TestTables1795478400900";

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `tenshi_test_items` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, `code` varchar(100) NOT NULL, `name` varchar(200) NOT NULL, " +
            "`tenant` varchar(50) NULL, `user_id` varchar(100) NULL, `is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, `updated_date` datetime NULL, " +
            "UNIQUE INDEX `IDX_c15abc0beda66b4c5569bd509c` (`code`), PRIMARY KEY (`id`)) ENGINE=InnoDB");
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `tenshi_test_plain_items` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, `code` varchar(100) NOT NULL, PRIMARY KEY (`id`)) ENGINE=InnoDB");

        // PostgreSQL gets the extension pgvector with its first table that has a vector
        if (queryRunner.connection.options.type === "postgres" || (await detectVectorSupport(queryRunner.connection)).supported) {
            await queryRunner.query(
                "CREATE TABLE IF NOT EXISTS `tenshi_test_embeddings` (" +
                "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, `label` varchar(100) NOT NULL, " +
                "`owner` varchar(50) NULL, `is_deleted` tinyint NOT NULL DEFAULT '0', " +
                vectorColumnDefinition("embedding", TEST_EMBEDDING_DIMENSIONS) + ", " +
                vectorIndexDefinition({ table: "tenshi_test_embeddings", column: "embedding", distance: "cosine", m: 16 }) + ", " +
                "PRIMARY KEY (`id`)) ENGINE=InnoDB");
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_test_embeddings`");
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_test_plain_items`");
        await queryRunner.query("DROP TABLE IF EXISTS `tenshi_test_items`");
    }
}
