import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { schemaDiff } from '@TenshiJS/persistance/Setup';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { checkSlug } from '@TenshiJS/tenancy/OrgSlug';
import { fillMissingSlugs } from '@TenshiJS/tenancy/OrgSlugFill';
import { OrganizationBranding1795478403800 } from '@TenshiJS/migrations/organization/1795478403800-OrganizationBranding';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    against MariaDB: the migration of the branding (2.1l.1). The columns and the unique slug exist and match the entities; the companies that
    exist before it (no slug) get a stable, valid and different one, in a fixed order; running it again changes nothing. It only removes the
    rows it created.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();

describeWithDb('migration OrganizationBranding: slugs of the companies that already exist', () => {
    let dataSource: DataSource;
    const created: string[] = [];

    /** A company as the old versions made it: no slug, an order by its creation date. */
    async function oldCompany(name: string, createdDate: string): Promise<string> {
        const id = randomUUID();
        await dataSource.query("INSERT INTO organizations (id, name, status, created_by, created_date) VALUES (?, ?, 'active', ?, ?)", [id, name, `${run}-user`, createdDate]);
        created.push(id);
        return id;
    }
    const slugsOf = async (ids: string[]): Promise<Array<string | null>> => {
        const rows: Array<{ id: string; slug: string | null }> = await dataSource.query('SELECT id, slug FROM organizations WHERE id IN (?)', [ids]);
        return ids.map(id => rows.find(row => row.id === id)!.slug);
    };

    beforeAll(async () => {
        dataSource = await Database.getInstance(applicationEntities(config));
    });

    afterAll(async () => {
        if (created.length > 0) await dataSource.query('DELETE FROM organizations WHERE id IN (?)', [created]);
        await Database.closeConnection();
    });

    it('the table has the columns, the slug is unique, the retired slugs have their table, and the schema matches the entities', async () => {
        const columns: Array<{ COLUMN_NAME: string }> = await dataSource.query(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations'");
        expect(columns.map(column => column.COLUMN_NAME)).toEqual(expect.arrayContaining([
            'slug', 'display_name', 'accent_color', 'hide_powered_by', 'logo_storage_key', 'logo_content_type', 'logo_width', 'logo_height']));
        const [unique]: Array<{ NON_UNIQUE: number }> = await dataSource.query(
            "SELECT NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND INDEX_NAME = 'UQ_organizations_slug'");
        expect(Number(unique.NON_UNIQUE)).toBe(0);
        const [{ n }] = await dataSource.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organization_retired_slugs'");
        expect(Number(n)).toBe(1);
        expect((await schemaDiff(dataSource)).up).toEqual([]);
    });

    it('a company that exists gets a slug made from its name; the same name twice, a reserved word and a name with no letters still get different valid ones', async () => {
        const first = await oldCompany(`Panadería ${run}`, '2020-01-01 10:00:00');
        const second = await oldCompany(`Panadería ${run}`, '2020-01-02 10:00:00');
        const reserved = await oldCompany('Admin', '2020-01-03 10:00:00');
        const noLetters = await oldCompany('日本語', '2020-01-04 10:00:00');
        const ids = [first, second, reserved, noLetters];
        expect(await slugsOf(ids)).toEqual([null, null, null, null]);

        const runner = dataSource.createQueryRunner();
        try {
            await new OrganizationBranding1795478403800().up(runner);
        } finally {
            await runner.release();
        }
        const slugs = (await slugsOf(ids)) as string[];
        // The oldest company keeps the plain name; the second one has the first characters of its id
        expect(slugs[0]).toBe(`panaderia-${run}`.toLowerCase());
        expect(slugs[1]).toBe(`panaderia-${run}-${second.replace(/-/g, '').slice(0, 6)}`.toLowerCase());
        for (const slug of slugs) expect(checkSlug(slug)).toEqual({ ok: true, slug });
        expect(new Set(slugs).size).toBe(4);
        expect(slugs[2]).not.toBe('admin');
    });

    it('running it again changes nothing, and a company without a slug that appears later is filled the same way', async () => {
        const ids = created.slice(0, 4);
        const before = await slugsOf(ids);
        const runner = dataSource.createQueryRunner();
        try {
            await new OrganizationBranding1795478403800().up(runner);
        } finally {
            await runner.release();
        }
        expect(await slugsOf(ids)).toEqual(before);

        // What tenancy:to-multi makes with a plain INSERT
        const late = await oldCompany(`Panadería ${run}`, '2021-01-01 10:00:00');
        expect(await fillMissingSlugs(dataSource.manager)).toBeGreaterThanOrEqual(1);
        const [slug] = (await slugsOf([late])) as string[];
        expect(checkSlug(slug).ok).toBe(true);
        expect(before).not.toContain(slug);
        expect(await fillMissingSlugs(dataSource.manager)).toBe(0);
    });

    it('two companies cannot have the same slug (the database refuses it)', async () => {
        const [first, second] = created;
        const [slug] = (await slugsOf([first])) as string[];
        await expect(dataSource.query('UPDATE organizations SET slug = ? WHERE id = ?', [slug, second])).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
        // Many companies without a slug are fine (NULL is never equal to NULL)
        await dataSource.query('UPDATE organizations SET slug = NULL WHERE id IN (?)', [[second, created[2]]]);
        expect(await slugsOf([second, created[2]])).toEqual([null, null]);
    });
});
