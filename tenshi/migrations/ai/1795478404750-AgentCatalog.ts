import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * 3.1.22, the agents use the app: ai_runs.max_credits, the cap of credits of one run (null: no cap of its own). Before
 * the call that would pass it, the run pauses (reason budget) and the person goes on with a higher cap or closes it.
 * It can run again.
 */
export class AgentCatalog1795478404750 implements MigrationInterface {
    name = "AgentCatalog1795478404750";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_runs", "max_credits", "int UNSIGNED NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "ai_runs", "max_credits");
    }
}
