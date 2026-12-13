import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * Every call of ai_usage says whose space it belongs to and what it cost in credits (module ai, 3.1.1):
 *  - organization_id: the active organization of the call (multi-tenant), NULL in single mode and for
 *                     the calls of the system; with the index (organization_id, created_date) the
 *                     summary of one organization reads only its rows;
 *  - credits:         the credits the call was charged (module credits), 0 when it was free or the
 *                     module is off.
 * Old rows keep NULL and 0. It can run again (only what is missing is added).
 */
export class AiUsageOrganizationAndCredits1795478404590 implements MigrationInterface {
    name = "AiUsageOrganizationAndCredits1795478404590";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "ai_usage", "organization_id", "varchar(36) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "ai_usage", "credits", "int UNSIGNED NOT NULL DEFAULT 0");
        await createIndexIfMissing(queryRunner, "ai_usage", "IDX_ai_usage_organization_created", ["organization_id", "created_date"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "ai_usage", "IDX_ai_usage_organization_created")) {
            await queryRunner.query("DROP INDEX `IDX_ai_usage_organization_created` ON `ai_usage`");
        }
        await dropColumnIfExists(queryRunner, "ai_usage", "credits");
        await dropColumnIfExists(queryRunner, "ai_usage", "organization_id");
    }
}
