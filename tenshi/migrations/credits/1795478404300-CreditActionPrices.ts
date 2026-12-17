import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1p.2 (module credits): the price in credits of any action of the application (tenshi/entity/CreditActionPrice.ts).
 *  - credit_action_prices: one row per action declared in the code (declareCreditAction: "product_description" costs 5), unique code. The start
 *    adds the actions that are missing and never touches a row that exists (the platform may have changed its price or turned it off).
 *
 * The table is created empty (the start seeds it, see tenshi/credits/CreditActions.ts). It can run again (IF NOT EXISTS).
 */
export class CreditActionPrices1795478404300 implements MigrationInterface {
    name = "CreditActionPrices1795478404300";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_action_prices` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`code` varchar(100) NOT NULL, " +
            "`name` varchar(150) NOT NULL, " +
            "`description` varchar(500) NULL DEFAULT NULL, " +
            "`credits` bigint UNSIGNED NOT NULL, " +
            "`is_active` tinyint NOT NULL DEFAULT 1, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_credit_action_prices_code` (`code`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `credit_action_prices`");
    }
}
