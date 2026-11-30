import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The UDC lists of :
 *  - units_dynamic_central.type stops being a fixed list (an enum of three values of another project):
 *    it is a text checked against the types the modules declare and UDC.TYPES;
 *  - units_dynamic_central.metadata: optional extra data as JSON.
 *
 * The rows keep their values (the old types are plain texts now). On a database created after
 * the table already has this shape (UnitDynamicCentral1795478400130): nothing changes.
 */
export class UdcTypesAndMetadata1795478401200 implements MigrationInterface {
    name = "UdcTypesAndMetadata1795478401200";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await queryRunner.query("ALTER TABLE `units_dynamic_central` MODIFY `type` varchar(100) NULL");
        await addColumnIfMissing(queryRunner, "units_dynamic_central", "metadata", "json NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // The type stays a text: going back to a fixed list could lose the types written since then
        await dropColumnIfExists(queryRunner, "units_dynamic_central", "metadata");
    }
}
