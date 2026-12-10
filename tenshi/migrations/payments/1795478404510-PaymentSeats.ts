import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Phase 2.1r (module payments): payments.quantity is the number of seats a payment of a per-seat price pays (the receipt says
 * "5 seats x 7.00" and the subscription gets those seats when it succeeds). null = not sold by seat, like every payment of before.
 * Nothing is deleted; it can run again (it checks the column first).
 */
export class PaymentSeats1795478404510 implements MigrationInterface {
    name = "PaymentSeats1795478404510";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "payments", "quantity", "int unsigned NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "payments", "quantity");
    }
}
