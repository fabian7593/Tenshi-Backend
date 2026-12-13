import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.3: each plan decides how many credits its customers may use before paying them (the overage, with
 * CREDITS.OVERAGE.ENABLED): plan_credits.overage_max, 0 = none, the default. It can run again.
 */
export class PlanCreditOverage1795478404620 implements MigrationInterface {
    name = "PlanCreditOverage1795478404620";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "plan_credits", "overage_max", "bigint UNSIGNED NOT NULL DEFAULT 0");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "plan_credits", "overage_max");
    }
}
