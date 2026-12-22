import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/**
 * Where the line of the chat for the customers was opened (customer_chat_settings.seen): the screen of the company says whether its
 * website already has the line, and which address is missing in the list. It can run again on a database that already has it.
 */
export class CustomerChatSeen1797600000100 implements MigrationInterface {
    name = "CustomerChatSeen1797600000100";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "customer_chat_settings", "seen", "text NULL DEFAULT NULL");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await dropColumnIfExists(queryRunner, "customer_chat_settings", "seen");
    }
}
