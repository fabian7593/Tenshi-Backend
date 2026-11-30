import { MigrationInterface, QueryRunner } from "typeorm";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { assertMySqlFamily, vectorColumnDefinition, vectorIndexDefinition } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * Optional sample of vectors (the module semantic, loaded only while it is on or installed; MariaDB 11.7+): the table of
 * SemanticNote with an embedding of VECTOR.DIMENSIONS numbers and its vector index
 * (VECTOR.DISTANCE, VECTOR.M).
 *
 * The dimensions are fixed when the table is created: to change the embedding model later, write
 * a new migration (a new column or table) and fill it again.
 */
export class SemanticNotesSample1795478400300 implements MigrationInterface {
    name = "SemanticNotesSample1795478400300";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        const vector = ConfigManager.getInstance().getConfig().VECTOR;

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `semantic_notes` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`title` varchar(200) NOT NULL, " +
            "`content` text NOT NULL, " +
            "`user_id` varchar(100) NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            vectorColumnDefinition("embedding", vector.DIMENSIONS) + ", " +
            vectorIndexDefinition({ table: "semantic_notes", column: "embedding", indexName: "idx_semantic_notes_embedding",
                                    distance: vector.DISTANCE, m: vector.M }) + ", " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `semantic_notes`");
    }
}
