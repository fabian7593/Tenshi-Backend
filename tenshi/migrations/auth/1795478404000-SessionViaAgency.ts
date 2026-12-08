import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The agency shape (module organizations, 2.1l.2 security review): user_sessions.via_agency_id, the agency whose rule let the person into a
 * client workspace (null for every other session). Ending "the sessions that came through the agency" then touches exactly those, never
 * the session of a person who left the agency and is a member of the client in their own right. Nothing is deleted and it can run again.
 */
export class SessionViaAgency1795478404000 implements MigrationInterface {
    name = "SessionViaAgency1795478404000";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "user_sessions", "via_agency_id", "varchar(36) NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "user_sessions", "via_agency_id");
    }
}
