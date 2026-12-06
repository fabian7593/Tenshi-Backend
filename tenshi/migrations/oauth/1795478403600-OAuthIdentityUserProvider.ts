import { MigrationInterface, QueryRunner } from "typeorm";
import { assertMySqlFamily, createIndexIfMissing, hasIndex } from "tenshi/persistance/MigrationHelpers";

/**
 * One login-provider account per provider and user (Tenshi 2.1): a unique index on oauth_identities (user_id, provider).
 * Before this, a user could link two Google accounts and unlinking deleted both.
 *
 * If some user already has two accounts of the same provider, the migration STOPS before changing anything and says
 * which rows they are. It never deletes data: keep the account you want, remove the other row yourself
 * (DELETE FROM oauth_identities WHERE id = ...), and run the migrations again.
 *
 * It can run again on a database that already has the index.
 */
export class OAuthIdentityUserProvider1795478403600 implements MigrationInterface {
    name = "OAuthIdentityUserProvider1795478403600";

    private static readonly INDEX = "IDX_oauth_identities_user_provider";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        if (!(await queryRunner.hasTable("oauth_identities"))) {
            return;
        }
        if (await hasIndex(queryRunner, "oauth_identities", OAuthIdentityUserProvider1795478403600.INDEX)) {
            return;
        }

        const duplicates: Array<{ user_id: string; provider: string; ids: string; total: number | string }> = await queryRunner.query(
            "SELECT user_id, provider, COUNT(*) AS total, GROUP_CONCAT(id ORDER BY id) AS ids " +
            "FROM oauth_identities GROUP BY user_id, provider HAVING COUNT(*) > 1 ORDER BY user_id, provider");
        if (duplicates.length > 0) {
            const lines = duplicates.slice(0, 50).map(row =>
                `  user_id=${row.user_id} provider=${row.provider}: ${row.total} accounts (oauth_identities.id ${row.ids})`);
            const more = duplicates.length > 50 ? `\n  ... and ${duplicates.length - 50} more` : "";
            throw new Error(
                `${this.name} stopped: these users have more than one account of the same login provider, and from 2.1 a user has one per provider.\n` +
                `${lines.join("\n")}${more}\n` +
                "Nothing was changed. Keep the account you want, delete the other rows of oauth_identities yourself " +
                "(DELETE FROM oauth_identities WHERE id = <id>), and run the migrations again.");
        }

        await createIndexIfMissing(queryRunner, "oauth_identities", OAuthIdentityUserProvider1795478403600.INDEX, ["user_id", "provider"], true);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        if (await queryRunner.hasTable("oauth_identities")
            && await hasIndex(queryRunner, "oauth_identities", OAuthIdentityUserProvider1795478403600.INDEX)) {
            await queryRunner.query("DROP INDEX `IDX_oauth_identities_user_provider` ON `oauth_identities`");
        }
    }
}
