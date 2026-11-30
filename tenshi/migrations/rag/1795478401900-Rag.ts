import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The RAG (module rag; tenshi/entity/RagDocument.ts and RagChunk.ts):
 *  - rag_documents: the documents of every owner and collection, with their text, revision and state;
 *  - rag_chunks:    their chunks, with a FULLTEXT index for the keyword search (no vectors needed).
 *
 * The tables are created empty. It can run again (IF NOT EXISTS). The table ai_chunks of the first RAG
 * (2.0 development builds, module vector) is not touched.
 */
export class Rag1795478401900 implements MigrationInterface {
    name = "Rag1795478401900";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `rag_documents` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`document_key` char(64) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`collection` varchar(100) NOT NULL DEFAULT 'default', " +
            "`source` varchar(350) NOT NULL, " +
            "`title` varchar(250) NULL DEFAULT NULL, " +
            "`content` mediumtext NOT NULL, " +
            "`content_hash` char(64) NOT NULL, " +
            "`char_count` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`chunk_count` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`revision` int UNSIGNED NOT NULL DEFAULT 1, " +
            "`status` varchar(20) NOT NULL DEFAULT 'queued', " +
            "`error_message` varchar(300) NULL DEFAULT NULL, " +
            "`extraction_id` int UNSIGNED NULL DEFAULT NULL, " +
            "`indexed_date` datetime NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_rag_documents_key` (`document_key`), " +
            "INDEX `IDX_rag_documents_owner` (`user_id`, `collection`), " +
            "INDEX `IDX_rag_documents_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `rag_chunks` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`document_id` int UNSIGNED NOT NULL, " +
            "`scope_key` varchar(210) NOT NULL, " +
            "`chunk_index` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`content` text NOT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "INDEX `IDX_rag_chunks_document` (`document_id`), " +
            "INDEX `IDX_rag_chunks_scope` (`tenant_id`, `scope_key`), " +
            "FULLTEXT INDEX `FT_rag_chunks_content` (`content`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `rag_chunks`");
        await queryRunner.query("DROP TABLE IF EXISTS `rag_documents`");
    }
}
