import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.3: each plan decides whether the credits of a period that were not used are kept
 * (plan_credits.rollover_max, the most credits carried to the next period; 0 = none, the default).
 * Old rows keep 0: their credits expire at the end of each period, as before. It can run again.
 */
export class PlanCreditRollover1795478404600 implements MigrationInterface {
    name = "PlanCreditRollover1795478404600";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "plan_credits", "rollover_max", "bigint UNSIGNED NOT NULL DEFAULT 0");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "plan_credits", "rollover_max");
    }
}
