import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The stored procedure of the logs (core module logs): GetLogsWithFilters, used by LogController
 * (parameters only, never pasted values). Before 2.0 it was part of SampleSchema.
 */
export class LogProcedures1795478400100 implements MigrationInterface {
    name = "LogProcedures1795478400100";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query("DROP PROCEDURE IF EXISTS `GetLogsWithFilters`");
        await queryRunner.query(
            "CREATE PROCEDURE `GetLogsWithFilters`(" +
            " IN pEnvironment VARCHAR(200), IN pUserId VARCHAR(200), IN pType VARCHAR(40), IN pPageSize INT, IN pPageNumber INT)\n" +
            "BEGIN\n" +
            "  DECLARE pOffset INT DEFAULT 0;\n" +
            "  DECLARE pLimit INT DEFAULT 50000;\n" +
            "  IF (pPageSize IS NOT NULL AND pPageSize <> 0) AND (pPageNumber IS NOT NULL AND pPageNumber <> 0) THEN\n" +
            "    SET pOffset = (pPageNumber - 1) * pPageSize;\n" +
            "    SET pLimit = pPageSize;\n" +
            "  END IF;\n" +
            "  SELECT id, method, class, type, action, https, message, data, created_date, user_id,\n" +
            "         ip_address, environment, platform, device_information\n" +
            "    FROM logs\n" +
            "   WHERE (COALESCE(pEnvironment, '') = '' OR environment = pEnvironment)\n" +
            "     AND (COALESCE(pUserId, '') = '' OR user_id = pUserId)\n" +
            "     AND (COALESCE(pType, '') = '' OR type = pType)\n" +
            "   ORDER BY id DESC\n" +
            "   LIMIT pLimit OFFSET pOffset;\n" +
            "END");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP PROCEDURE IF EXISTS `GetLogsWithFilters`");
    }
}
