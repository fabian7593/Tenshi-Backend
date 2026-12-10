import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1s (module payments): receipts.language holds 10 characters, like every column of a language ("pt-BR" and "zh-CN" are the
 * longest today). Every receipt keeps its language; it can run again.
 */
export class ReceiptLanguage1795478404410 implements MigrationInterface {
    name = "ReceiptLanguage1795478404410";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query("ALTER TABLE `receipts` MODIFY `language` varchar(10) NOT NULL DEFAULT 'en'");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // The five languages of Tenshi fit in 5 characters: nothing is cut
        await queryRunner.query("ALTER TABLE `receipts` MODIFY `language` varchar(5) NOT NULL DEFAULT 'en'");
    }
}
