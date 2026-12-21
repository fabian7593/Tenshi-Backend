import { randomUUID } from 'crypto';
import { DataSource, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { applicationEntities } from '@TenshiJS/app/Entities';
import { User } from '@TenshiJS/entity/User';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { getSuperAdminRole } from '@TenshiJS/rbac/SuperAdmin';
import { moveWebhookDestinations } from '@TenshiJS/builtin/webhooks/services/WebhookTenancy';
import { describeWithDb, newRunId } from '../support/testEnv';

/*
    Against MariaDB: after a move to multi-tenant mode with the strategy "shared" (every row got the default company), the
    destinations of the super admin are the platform's again, and the ones of a person stay in the company. Only the rows
    of this run are touched.
*/

const config = ConfigManager.getInstance().getConfig();
const run = newRunId();

describeWithDb('integration: the webhooks when the data moves to multi-tenant mode', () => {
    let ds: DataSource;
    const ids: Record<'superAdmin' | 'person', string> = { superAdmin: '', person: '' };
    const defaultCompany = randomUUID();

    async function destinationOf(userId: string): Promise<number> {
        const result = await ds.query(
            "INSERT INTO webhook_endpoints (user_id, organization_id, url, secret_encrypted, events) VALUES (?, ?, ?, 'v1.test', '[]')",
            [userId, defaultCompany, `https://${run}.example.com/hook`]);
        return Number(result.insertId);
    }

    beforeAll(async () => {
        ds = await Database.getInstance(applicationEntities(config));
        for (const [who, role] of [['superAdmin', getSuperAdminRole()], ['person', config.ROLES.CLIENT_ROLE]] as const) {
            const user = await ds.getRepository(User).save(Object.assign(new User(), {
                email: `${run}-${who}@example.com`, first_name: 'Ana', last_name: 'Ejemplo', password: await hashPassword('Valid#Pass1'),
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
            ids[who] = String(user.id);
        }
    });

    afterAll(async () => {
        await ds.query('DELETE FROM webhook_endpoints WHERE url LIKE ?', [`https://${run}.%`]);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
    });

    it('gives the destinations of the super admin back to the platform and leaves the ones of a person in the company', async () => {
        expect(getSuperAdminRole()).toBeTruthy();
        const platform = await destinationOf(ids.superAdmin);
        const personal = await destinationOf(ids.person);

        const moved = await moveWebhookDestinations({ to: 'multi', query: (sql, params) => ds.query(sql, params as unknown[]) });
        expect(moved).toBeGreaterThanOrEqual(1);
        const rows = await ds.query('SELECT id, organization_id FROM webhook_endpoints WHERE id IN (?) ORDER BY id', [[platform, personal]]);
        expect(rows.map((row: any) => [Number(row.id), row.organization_id])).toEqual([[platform, null], [personal, defaultCompany]]);

        // To single, and again to multi: nothing more changes
        expect(await moveWebhookDestinations({ to: 'single', query: (sql, params) => ds.query(sql, params as unknown[]) })).toBe(0);
        await moveWebhookDestinations({ to: 'multi', query: (sql, params) => ds.query(sql, params as unknown[]) });
        const again = await ds.query('SELECT organization_id FROM webhook_endpoints WHERE id = ?', [personal]);
        expect(again[0].organization_id).toBe(defaultCompany);
    });
});
