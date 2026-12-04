import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Invitations that can be sent again (module organizations): how many times one was resent and when its
 * link was last made. Nothing is deleted; the rows that exist keep working (0 resends).
 * It can run again (it checks each column first).
 */
export class InvitationResend1795478403100 implements MigrationInterface {
    name = "InvitationResend1795478403100";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "organization_invitations", "resend_count", "int UNSIGNED NOT NULL DEFAULT 0");
        await addColumnIfMissing(queryRunner, "organization_invitations", "last_sent_at", "datetime NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "organization_invitations", "last_sent_at");
        await dropColumnIfExists(queryRunner, "organization_invitations", "resend_count");
    }
}
