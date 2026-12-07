import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The billing details of an owner (module billing, table billing_details): the legal name, tax id, address and email that
 * go on the receipts. One row per billing owner (the organization in multi-tenant mode, the user in single mode), every
 * field optional. It can run again (IF NOT EXISTS).
 */
export class BillingDetails1795478403730 implements MigrationInterface {
    name = "BillingDetails1795478403730";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `billing_details` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`owner_id` varchar(100) NOT NULL, " +
            "`organization_id` varchar(36) NULL DEFAULT NULL, " +
            "`legal_name` varchar(200) NULL DEFAULT NULL, " +
            "`tax_id` varchar(60) NULL DEFAULT NULL, " +
            "`address_line1` varchar(200) NULL DEFAULT NULL, " +
            "`address_line2` varchar(200) NULL DEFAULT NULL, " +
            "`city` varchar(100) NULL DEFAULT NULL, " +
            "`state` varchar(100) NULL DEFAULT NULL, " +
            "`postal_code` varchar(30) NULL DEFAULT NULL, " +
            "`country` char(2) NULL DEFAULT NULL, " +
            "`email` varchar(255) NULL DEFAULT NULL, " +
            "`updated_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_billing_details_owner` (`owner_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `billing_details`");
    }
}
