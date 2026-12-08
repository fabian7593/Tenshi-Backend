import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists } from "@TenshiJS/persistance/MigrationHelpers";
import { stableSlugFor } from "@TenshiJS/tenancy/OrgSlug";

/**
 * The branding of a company (module organizations, 2.1l.1): its slug (the address of its sign-in page), the name it shows, its
 * accent color, the logo and "hide the SaaS brand"; and the table of the slugs a company gave up (another company waits before it
 * takes one). Every company that exists gets a slug made from its name and id, in a fixed order (oldest first), so the result is
 * always the same; then the slug becomes unique. Nothing is deleted. It can run again (each column, the table and the index are
 * checked first and a company that already has a slug keeps it).
 */
export class OrganizationBranding1795478403800 implements MigrationInterface {
    name = "OrganizationBranding1795478403800";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "organizations", "slug", "varchar(40) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "display_name", "varchar(150) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "accent_color", "varchar(7) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "hide_powered_by", "tinyint NOT NULL DEFAULT 0");
        await addColumnIfMissing(queryRunner, "organizations", "logo_storage_key", "varchar(200) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "logo_content_type", "varchar(50) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "logo_width", "int UNSIGNED NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "logo_height", "int UNSIGNED NULL DEFAULT NULL");

        await queryRunner.query(
            "CREATE TABLE IF NOT EXISTS `organization_retired_slugs` (" +
            "`id` int UNSIGNED NOT NULL AUTO_INCREMENT, " +
            "`slug` varchar(40) NOT NULL, " +
            "`organization_id` varchar(36) NOT NULL, " +
            "`retired_at` datetime NOT NULL, " +
            "PRIMARY KEY (`id`)" +
            ") ENGINE=InnoDB");
        await createIndexIfMissing(queryRunner, "organization_retired_slugs", "IDX_retired_slugs_slug", ["slug", "retired_at"]);

        // A slug for every company that has none: oldest first, so the order (and the result) never changes
        const rows: Array<{ id: string; name: string; slug: string | null }> = await queryRunner.query(
            "SELECT id, name, slug FROM organizations ORDER BY created_date ASC, id ASC");
        const taken = new Set(rows.filter(row => row.slug !== null).map(row => String(row.slug)));
        for (const row of rows) {
            if (row.slug !== null) continue;
            const slug = stableSlugFor(String(row.name), String(row.id), taken);
            taken.add(slug);
            await queryRunner.query("UPDATE organizations SET slug = ? WHERE id = ? AND slug IS NULL", [slug, row.id]);
        }
        await createIndexIfMissing(queryRunner, "organizations", "UQ_organizations_slug", ["slug"], true);
        await createIndexIfMissing(queryRunner, "organizations", "IDX_organizations_logo", ["logo_storage_key"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query("DROP TABLE IF EXISTS `organization_retired_slugs`");
        for (const column of ["logo_height", "logo_width", "logo_content_type", "logo_storage_key", "hide_powered_by", "accent_color", "display_name"]) {
            await dropColumnIfExists(queryRunner, "organizations", column);
        }
        // The unique index goes with its column
        await dropColumnIfExists(queryRunner, "organizations", "slug");
    }
}
