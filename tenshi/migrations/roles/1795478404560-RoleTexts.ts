import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, dropColumnIfExists } from "tenshi/persistance/MigrationHelpers";

/** The texts the seed wrote until now: [system_key, name, description]. A role that still has them was never changed by anybody. */
const SEEDED_TEXTS: ReadonlyArray<readonly [string, string, string]> = [
    ["super_admin", "Super administrator", "Every permission, always. Manages the roles, the permissions and the other administrators."],
    ["admin", "Administrator", "Manages the application below the super admin."],
    ["admin", "Administrator", "Manages an organization: its members, invitations, roles inside it, billing and settings."],
    ["client", "Client", "The role of the accounts that register."],
    ["owner", "Organization owner", "Owns an organization: what a client does, plus its members, invitations and settings."],
];

/**
 * Phase 2.1r.2 (module roles): roles.texts_key says which texts of tenshi/data/json/i18n/roles.<language>.json a role shows, so the roles
 * Tenshi ships read in the language of each person. null: somebody wrote the texts of the role, and they come as they are.
 *
 * The system roles (and the copies a company made of them) that still have the texts of the seed get their key; the ones somebody renamed
 * stay as they are. No text is changed; it can run again.
 */
export class RoleTexts1795478404560 implements MigrationInterface {
    name = "RoleTexts1795478404560";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "roles", "texts_key", "varchar(30) NULL DEFAULT NULL");
        for (const [key, name, description] of SEEDED_TEXTS) {
            await queryRunner.query(
                "UPDATE `roles` SET `texts_key` = ? WHERE `texts_key` IS NULL AND `system_key` = ? AND BINARY `name` = ? AND BINARY `description` = ?",
                [key, key, name, description]);
            await queryRunner.query(
                "UPDATE `roles` c INNER JOIN `roles` t ON t.`code` = c.`based_on` AND t.`organization_id` IS NULL AND t.`system_key` = ? " +
                "SET c.`texts_key` = ? WHERE c.`texts_key` IS NULL AND c.`organization_id` IS NOT NULL AND BINARY c.`name` = ? AND BINARY c.`description` = ?",
                [key, key, name, description]);
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await dropColumnIfExists(queryRunner, "roles", "texts_key");
    }
}
