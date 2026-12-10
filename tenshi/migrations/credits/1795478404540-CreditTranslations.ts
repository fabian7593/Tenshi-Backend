import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1r.2 (module credits): the texts a customer reads in other languages (tenshi/i18n/Translations.ts).
 *   - credit_packs.translations: the name of a pack.
 *   - credit_action_prices.translations: the name and the description of an action that costs credits.
 * null = only the original, like every row of before. Nothing is deleted; it can run again (it checks each column first).
 */
export class CreditTranslations1795478404540 implements MigrationInterface {
    name = "CreditTranslations1795478404540";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "credit_packs", "translations", "json NULL");
        await addColumnIfMissing(queryRunner, "credit_action_prices", "translations", "json NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "credit_action_prices", "translations");
        await dropColumnIfExists(queryRunner, "credit_packs", "translations");
    }
}
