import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily, createIndexIfMissing, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * Sessions (2.1l.2 security review): the index of user_sessions.via_agency_id (the column made by SessionViaAgency1795478404000, that now
 * lives in this folder too). Ending the access of an agency looks for its open sessions by this column; without the index it would read the
 * whole table. Nothing is deleted and it can run again.
 */
export class SessionViaAgencyIndex1795478404010 implements MigrationInterface {
    name = "SessionViaAgencyIndex1795478404010";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await createIndexIfMissing(queryRunner, "user_sessions", "IDX_user_sessions_via_agency", ["via_agency_id", "ended_at"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "user_sessions", "IDX_user_sessions_via_agency")) {
            await queryRunner.query("DROP INDEX `IDX_user_sessions_via_agency` ON `user_sessions`");
        }
    }
}
