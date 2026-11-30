import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Large files (module uploads; tenshi/entity/Upload.ts, DataImport.ts, TextExtraction.ts):
 *  - uploads:          the resumable uploads (tus): owner, progress, state, checksum and expiry;
 *  - data_imports:     the CSV imports with their progress and their report of wrong rows;
 *  - text_extractions: the text of the PDF and DOCX files, for the RAG.
 *
 * The tables are created empty. It can run again (IF NOT EXISTS).
 */
export class Uploads1795478401700 implements MigrationInterface {
    name = "Uploads1795478401700";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `uploads` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`upload_id` varchar(64) NOT NULL, " +
            "`storage_key` varchar(200) NOT NULL, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`file_name` varchar(350) NOT NULL, " +
            "`content_type` varchar(150) NULL DEFAULT NULL, " +
            "`size` bigint UNSIGNED NOT NULL, " +
            "`bytes_received` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`status` varchar(20) NOT NULL DEFAULT 'active', " +
            "`checksum` varchar(140) NULL DEFAULT NULL, " +
            "`target` varchar(50) NOT NULL DEFAULT 'document', " +
            "`target_id` varchar(64) NULL DEFAULT NULL, " +
            "`error_message` varchar(300) NULL DEFAULT NULL, " +
            "`metadata` text NULL, " +
            "`expires_at` datetime NOT NULL, " +
            "`completed_at` datetime NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_uploads_upload_id` (`upload_id`), " +
            "INDEX `IDX_uploads_owner` (`owner_id`, `status`), " +
            "INDEX `IDX_uploads_status_expiry` (`status`, `expires_at`), " +
            "INDEX `IDX_uploads_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `data_imports` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`importer` varchar(100) NOT NULL, " +
            "`source_key` varchar(500) NOT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'queued', " +
            "`total_bytes` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`read_bytes` bigint UNSIGNED NOT NULL DEFAULT 0, " +
            "`processed_rows` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`imported_rows` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`failed_rows` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`errors` text NULL, " +
            "`error_message` varchar(300) NULL DEFAULT NULL, " +
            "`started_at` datetime NULL DEFAULT NULL, " +
            "`finished_at` datetime NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_data_imports_owner` (`owner_id`, `status`), " +
            "INDEX `IDX_data_imports_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `text_extractions` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`source_key` varchar(500) NOT NULL, " +
            "`source_name` varchar(350) NOT NULL, " +
            "`kind` varchar(10) NOT NULL, " +
            "`status` varchar(20) NOT NULL DEFAULT 'queued', " +
            "`page_count` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`char_count` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`truncated` tinyint NOT NULL DEFAULT 0, " +
            "`text` longtext NULL, " +
            "`error_message` varchar(300) NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "INDEX `IDX_text_extractions_owner` (`owner_id`, `status`), " +
            "INDEX `IDX_text_extractions_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `text_extractions`");
        await queryRunner.query("DROP TABLE IF EXISTS `data_imports`");
        await queryRunner.query("DROP TABLE IF EXISTS `uploads`");
    }
}

