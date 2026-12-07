import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * When the card is asked for a free trial (module billing): billing_trials.card_mode is the mode that was live when
 * the trial started ("end": the card is asked before the trial ends; "start": the card is saved when the trial starts
 * and charged when it ends). A later change of PLANS.TRIAL_PAYMENT_METHOD only affects new trials. Every trial that
 * exists keeps "end" (the only mode there was). It can run again (it checks the column first).
 */
export class TrialCardMode1795478403720 implements MigrationInterface {
    name = "TrialCardMode1795478403720";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "billing_trials", "card_mode", "varchar(10) NOT NULL DEFAULT 'end'");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "billing_trials", "card_mode");
    }
}
