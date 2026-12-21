import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 4: an import keeps the columns the person matched (field -> header of the file, JSON) and the name of the file
 * (the title of the task and the name of the file of the rows with errors). It can run again.
 */
export class ImportColumns1797300000100 implements MigrationInterface {
    name = "ImportColumns1797300000100";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "data_imports", "column_map", "text NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "data_imports", "file_name", "varchar(350) NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "data_imports", "file_name");
        await dropColumnIfExists(queryRunner, "data_imports", "column_map");
    }
}
