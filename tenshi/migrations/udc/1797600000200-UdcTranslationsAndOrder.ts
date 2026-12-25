import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The options of a list as people read them:
 *  - units_dynamic_central.translations: the name in other languages (tenshi/i18n/Translations.ts);
 *  - units_dynamic_central.position: the order in which a form shows them (Small, Medium, Large).
 */
export class UdcTranslationsAndOrder1797600000200 implements MigrationInterface {
    name = "UdcTranslationsAndOrder1797600000200";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "units_dynamic_central", "translations", "json NULL");
        await addColumnIfMissing(queryRunner, "units_dynamic_central", "position", "int NOT NULL DEFAULT 0");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "units_dynamic_central", "position");
        await dropColumnIfExists(queryRunner, "units_dynamic_central", "translations");
    }
}
