import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * One free trial per owner ACCOUNT (module billing). billing_trials.owner_account_id is the person behind the owner of
 * the trial: the user in single mode, the creator of the organization in multi mode. Its unique index (NULL does not
 * count) makes the database refuse a second trial for the same person, also when two requests arrive at the same moment.
 *
 * The trials that exist keep their rows: each account keeps its oldest trial marked; a later trial of the same account
 * (it could exist before this rule) stays valid but unmarked, so nothing is deleted and the index can be created.
 * It can run again.
 */
export class TrialOwnerAccount1795478403400 implements MigrationInterface {
    name = "TrialOwnerAccount1795478403400";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        if (!(await addColumnIfMissing(queryRunner, "billing_trials", "owner_account_id", "varchar(100) NULL DEFAULT NULL"))) {
            await createIndexIfMissing(queryRunner, "billing_trials", "IDX_billing_trials_account", ["owner_account_id"], true);
            return;
        }
        if (await queryRunner.hasTable("organizations")) {
            await queryRunner.query(
                "UPDATE billing_trials t LEFT JOIN organizations o ON o.id = t.tenant_id SET t.owner_account_id = COALESCE(o.created_by, t.user_id)");
        } else {
            await queryRunner.query("UPDATE billing_trials SET owner_account_id = user_id");
        }
        // Only the oldest trial of each account keeps the mark
        await queryRunner.query(
            "UPDATE billing_trials t JOIN (SELECT owner_account_id, MIN(id) AS keep FROM billing_trials WHERE owner_account_id IS NOT NULL GROUP BY owner_account_id) k " +
            "ON k.owner_account_id = t.owner_account_id AND t.id <> k.keep SET t.owner_account_id = NULL");
        await createIndexIfMissing(queryRunner, "billing_trials", "IDX_billing_trials_account", ["owner_account_id"], true);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await hasIndex(queryRunner, "billing_trials", "IDX_billing_trials_account")) {
            await queryRunner.query("DROP INDEX `IDX_billing_trials_account` ON `billing_trials`");
        }
        await dropColumnIfExists(queryRunner, "billing_trials", "owner_account_id");
    }
}
