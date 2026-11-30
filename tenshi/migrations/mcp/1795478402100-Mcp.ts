import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The Model Context Protocol (module mcp; tenshi/entity/McpServer.ts and McpToken.ts):
 *  - mcp_servers: the allowlist of the external MCP servers Tenshi may call as a client (URL,
 *                 encrypted credentials, allowed tools with their approval, the definitions of the
 *                 last sync, the timeout);
 *  - mcp_tokens:  the tokens of the MCP server of Tenshi (only their SHA-256), with their scope of
 *                 tools, organization, expiry and revocation.
 *
 * The tables are created empty. It can run again (IF NOT EXISTS).
 */
export class Mcp1795478402100 implements MigrationInterface {
    name = "Mcp1795478402100";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `mcp_servers` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`name` varchar(20) NOT NULL, " +
            "`url` varchar(2000) NOT NULL, " +
            "`description` text NULL, " +
            "`auth_type` varchar(20) NOT NULL DEFAULT 'none', " +
            "`auth_header` varchar(100) NULL DEFAULT NULL, " +
            "`credentials_encrypted` text NULL, " +
            "`tools` text NOT NULL, " +
            "`tool_definitions` mediumtext NULL, " +
            "`synced_date` datetime NULL DEFAULT NULL, " +
            "`timeout_ms` int UNSIGNED NOT NULL DEFAULT 15000, " +
            "`is_active` tinyint NOT NULL DEFAULT 1, " +
            "`user_id` varchar(100) NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NULL DEFAULT NULL, " +
            "UNIQUE INDEX `UQ_mcp_servers_name` (`name`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `mcp_tokens` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`organization_id` varchar(100) NULL DEFAULT NULL, " +
            "`name` varchar(100) NOT NULL, " +
            "`token_hash` char(64) NOT NULL, " +
            "`token_prefix` varchar(20) NOT NULL, " +
            "`tools` text NULL, " +
            "`expires_at` datetime NOT NULL, " +
            "`last_used_at` datetime NULL DEFAULT NULL, " +
            "`revoked_date` datetime NULL DEFAULT NULL, " +
            "`is_deleted` tinyint NOT NULL DEFAULT 0, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NULL DEFAULT NULL, " +
            "UNIQUE INDEX `UQ_mcp_tokens_hash` (`token_hash`), " +
            "INDEX `IDX_mcp_tokens_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `mcp_tokens`");
        await queryRunner.query("DROP TABLE IF EXISTS `mcp_servers`");
    }
}
