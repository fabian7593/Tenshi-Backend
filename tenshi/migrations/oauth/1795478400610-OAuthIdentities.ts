import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily } from "tenshi/persistance/MigrationHelpers";

/**
 * The module oauth (social login): the accounts of Google, GitHub, LinkedIn... linked to each user
 * (tenshi/entity/OAuthIdentity.ts). Before 2.0 this table was created by SecurityAndPrivacy.
 *
 * It can run again on a database that already has it (IF NOT EXISTS).
 */
export class OAuthIdentities1795478400610 implements MigrationInterface {
    name = "OAuthIdentities1795478400610";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `oauth_identities` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`provider` varchar(30) NOT NULL, " +
            "`subject` varchar(255) NOT NULL, " +
            "`user_id` varchar(100) NOT NULL, " +
            "`email` varchar(250) NULL, " +
            "`email_verified` tinyint NOT NULL DEFAULT '0', " +
            "`created_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP, " +
            "`updated_date` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, " +
            "`last_login_at` datetime NULL, " +
            "UNIQUE INDEX `IDX_oauth_identities_provider_subject` (`provider`, `subject`), " +
            "INDEX `IDX_oauth_identities_user` (`user_id`), " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `oauth_identities`");
    }
}
