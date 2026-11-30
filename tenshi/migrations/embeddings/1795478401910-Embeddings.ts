import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The embeddings (module embeddings; tenshi/entity/EmbeddingVector.ts and EmbeddingModel.ts):
 *  - embedding_vectors: one vector per item, source and model, with its dimensions (a BLOB of float32,
 *                       the binary form of VECTOR: a model of other dimensions fits in the same table);
 *  - embedding_models:  the models used and the progress of their re-indexing.
 *
 * The tables are created empty. It can run again (IF NOT EXISTS).
 */
export class Embeddings1795478401910 implements MigrationInterface {
    name = "Embeddings1795478401910";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `embedding_vectors` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`source` varchar(50) NOT NULL, " +
            "`source_id` varchar(64) NOT NULL, " +
            "`scope_key` varchar(210) NOT NULL, " +
            "`model` varchar(200) NOT NULL, " +
            "`dimensions` smallint UNSIGNED NOT NULL, " +
            "`embedding` blob NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_embedding_vectors_item` (`source`, `source_id`, `model`), " +
            "INDEX `IDX_embedding_vectors_scope` (`source`, `model`, `scope_key`), " +
            "INDEX `IDX_embedding_vectors_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `embedding_models` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`model` varchar(200) NOT NULL, " +
            "`provider` varchar(20) NOT NULL, " +
            "`dimensions` smallint UNSIGNED NULL DEFAULT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'indexing', " +
            "`generation` int UNSIGNED NOT NULL DEFAULT 1, " +
            "`total` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`done` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`cursor_source` varchar(50) NULL DEFAULT NULL, " +
            "`cursor_id` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`error_message` varchar(300) NULL DEFAULT NULL, " +
            "`started_date` datetime NULL DEFAULT NULL, " +
            "`finished_date` datetime NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_embedding_models_model` (`model`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `embedding_models`");
        await queryRunner.query("DROP TABLE IF EXISTS `embedding_vectors`");
    }
}
