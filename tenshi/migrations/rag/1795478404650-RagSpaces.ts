import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";
import { isMultiTenant } from "tenshi/tenancy/Tenancy";
import { realignRagSpacesWith } from "tenshi/ai/rag/RagScopeKeys";

/**
 * Phase 3.1.8 (module rag): the sources of each space (tenshi/ai/rag/RagSpace.ts).
 *  - rag_documents.space: whose source it is (a person, "org:<id>" or "*"), the same owner as the wallet of credits.
 *    Every document gets the one of the mode in use: multi-tenant, the documents of an organization are its sources
 *    now, not of the person who added them. Its key and the scopes of its chunks and vectors follow.
 *  - rag_documents.shared_with_clients: an agency shares the document, read only, with its client workspaces.
 *  - rag_document_versions: who added each version of a source and when (never the old text). Every document
 *    that exists gets the row of its current version.
 *
 * It can run again (only what is missing is added; what is right already is not touched).
 */
export class RagSpaces1795478404650 implements MigrationInterface {
    name = "RagSpaces1795478404650";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "rag_documents", "space", "varchar(120) NOT NULL DEFAULT '*'");
        await addColumnIfMissing(queryRunner, "rag_documents", "shared_with_clients", "tinyint NOT NULL DEFAULT 0");
        await createIndexIfMissing(queryRunner, "rag_documents", "IDX_rag_documents_space", ["space", "collection"]);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `rag_document_versions` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`document_id` int UNSIGNED NOT NULL, " +
            "`revision` int UNSIGNED NOT NULL, " +
            "`title` varchar(250) NULL DEFAULT NULL, " +
            "`content_hash` char(64) NOT NULL, " +
            "`char_count` int UNSIGNED NOT NULL DEFAULT 0, " +
            "`uploaded_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_rag_document_versions_document` (`document_id`, `revision`), " +
            "INDEX `IDX_rag_document_versions_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await queryRunner.query(
            "INSERT IGNORE INTO rag_document_versions (tenant_id, document_id, revision, title, content_hash, char_count, uploaded_by, created_date) " +
            "SELECT tenant_id, id, revision, title, content_hash, char_count, user_id, updated_date FROM rag_documents WHERE is_deleted = 0");
        await realignRagSpacesWith((sql, params) => queryRunner.query(sql, params), isMultiTenant());
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `rag_document_versions`");
        if (await hasIndex(queryRunner, "rag_documents", "IDX_rag_documents_space")) {
            await queryRunner.query("DROP INDEX `IDX_rag_documents_space` ON `rag_documents`");
        }
        await dropColumnIfExists(queryRunner, "rag_documents", "shared_with_clients");
        await dropColumnIfExists(queryRunner, "rag_documents", "space");
    }
}
