import { MigrationInterface, QueryRunner } from "typeorm";
import { addColumnIfMissing, assertMySqlFamily, createIndexIfMissing, dropColumnIfExists } from "@TenshiJS/persistance/MigrationHelpers";

/**
 * The custom domain of a company (module organizations, 2.1q; TENANCY.CUSTOM_DOMAINS): the domain (unique, lower case, Punycode), its state
 * (pending, verified, failed), the token of its TXT record, when it was verified and last checked, and how many days in a row the daily
 * check failed. Nothing is deleted, no existing row changes (every new column starts null, the counter 0), and it can run again.
 */
export class OrganizationCustomDomain1795478404420 implements MigrationInterface {
    name = "OrganizationCustomDomain1795478404420";

    public async up(queryRunner: QueryRunner): Promise<void> {
        assertMySqlFamily(queryRunner, this.name);
        await addColumnIfMissing(queryRunner, "organizations", "custom_domain", "varchar(253) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "custom_domain_status", "varchar(10) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "custom_domain_token", "varchar(64) NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "custom_domain_verified_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "custom_domain_checked_at", "datetime NULL DEFAULT NULL");
        await addColumnIfMissing(queryRunner, "organizations", "custom_domain_failures", "int UNSIGNED NOT NULL DEFAULT 0");
        await createIndexIfMissing(queryRunner, "organizations", "UQ_organizations_custom_domain", ["custom_domain"], true);
        // The daily check reads by state and by the last time it looked
        await createIndexIfMissing(queryRunner, "organizations", "IDX_organizations_domain_check", ["custom_domain_status", "custom_domain_checked_at"]);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // The indexes go with their columns
        for (const column of ["custom_domain_failures", "custom_domain_checked_at", "custom_domain_verified_at", "custom_domain_token", "custom_domain_status", "custom_domain"]) {
            await dropColumnIfExists(queryRunner, "organizations", column);
        }
    }
}
