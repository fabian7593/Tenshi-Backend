import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.4: every call of ai_usage says the level of AI it was made for ("standard" or "advanced"), so the
 * customers see their usage by level without the models. NULL for the calls that name a profile
 * themselves (an agent, the system) and for the old rows. It can run again (only what is missing is added).
 */
export class AiUsageTier1795478404630 implements MigrationInterface {
    name = "AiUsageTier1795478404630";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_usage", "tier", "varchar(20) NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_usage", "tier");
    }
}
