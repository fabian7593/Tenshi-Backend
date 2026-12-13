import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex, quoteIdentifier } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 3.1.5 (module credits): the monthly caps of the AI credits (tenshi/entity/CreditCap.ts).
 *  - credit_caps: the caps an owner sets on its wallet: the whole wallet a month, each person of a role a month,
 *                 and one person (an exception that raises or lowers the cap of its role). 0 = no AI.
 *  - credit_reservations.user_id: who made the call, so the credits of each person in the month are known
 *                 (index wallet_id, user_id, created_date). NULL for the calls of the system and the old rows.
 *
 * The table is created empty. It can run again (only what is missing is added).
 */
export class CreditCaps1795478404640 implements MigrationInterface {
    name = "CreditCaps1795478404640";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `credit_caps` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`wallet_id` int UNSIGNED NOT NULL, " +
            "`tenant_id` varchar(36) NULL DEFAULT NULL, " +
            "`scope` varchar(10) NOT NULL, " +
            "`subject` varchar(100) NOT NULL DEFAULT '', " +
            "`monthly_credits` bigint UNSIGNED NOT NULL, " +
            "`created_by` varchar(100) NULL DEFAULT NULL, " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "UNIQUE INDEX `IDX_credit_caps_subject` (`wallet_id`, `scope`, `subject`), " +
            "INDEX `IDX_credit_caps_tenant` (`tenant_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await addColumnIfMissing(queryRunner, "credit_reservations", "user_id", "varchar(100) NULL DEFAULT NULL");
        await createIndexIfMissing(queryRunner, "credit_reservations", "IDX_credit_reservations_wallet_user", ["wallet_id", "user_id", "created_date"]);
        await createIndexIfMissing(queryRunner, "credit_reservations", "IDX_credit_reservations_wallet_created", ["wallet_id", "created_date"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const index of ["IDX_credit_reservations_wallet_user", "IDX_credit_reservations_wallet_created"]) {
            if (await hasIndex(queryRunner, "credit_reservations", index)) await queryRunner.query(`DROP INDEX ${quoteIdentifier(index)} ON \`credit_reservations\``);
        }
        await dropColumnIfExists(queryRunner, "credit_reservations", "user_id");
        await queryRunner.query("DROP TABLE IF EXISTS `credit_caps`");
    }
}
