import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 3.1.14 (module credits): credit_reservations.lot_source. A reservation that may only be paid with the credits of
 * one kind of lot says it ("purchase": a free plan that uses a paid model with the credits it bought, AI.FREE_PLAN_PAID_MODELS
 * "packs"); NULL = any lot, as before. It can run again (only what is missing is added).
 */
export class ReservationLotSource1795478404690 implements MigrationInterface {
    name = "ReservationLotSource1795478404690";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "credit_reservations", "lot_source", "varchar(20) NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "credit_reservations", "lot_source");
    }
}
