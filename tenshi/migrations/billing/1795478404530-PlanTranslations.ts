import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1r.2 (module billing): plans.translations, the name and the description of a plan in other languages
 * ({ "es": { "name": "Equipo" } }, see tenshi/i18n/Translations.ts). null = only the original, like every plan of before.
 * Nothing is deleted; it can run again (it checks the column first).
 */
export class PlanTranslations1795478404530 implements MigrationInterface {
    name = "PlanTranslations1795478404530";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "plans", "translations", "json NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "plans", "translations");
    }
}
