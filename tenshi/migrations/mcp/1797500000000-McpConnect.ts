import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 4, "Connect your AI" and "AI tools" (module mcp):
 *  - mcp_tokens.last_client:          where a token was last used (the name its MCP client gave when it connected);
 *  - mcp_servers.remote_tools:        every tool an external server offered at its last sync, to choose among them;
 *  - mcp_organization_settings:       what a company decides (whether its people may connect their own AI).
 *
 * It can run again (IF NOT EXISTS, and the columns only when missing).
 */
export class McpConnect1797500000000 implements MigrationInterface {
    name = "McpConnect1797500000000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await addColumnIfMissing(queryRunner, "mcp_tokens", "last_client", "varchar(100) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "mcp_servers", "remote_tools", "mediumtext NULL");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `mcp_organization_settings` (" +
            "`organization_id` varchar(36) NOT NULL, " +
            "`tokens_allowed` tinyint NOT NULL DEFAULT 1, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NULL DEFAULT NULL, " +
            "PRIMARY KEY (`organization_id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `mcp_organization_settings`");
        await dropColumnIfExists(queryRunner, "mcp_servers", "remote_tools");
        await dropColumnIfExists(queryRunner, "mcp_tokens", "last_client");
    }
}
