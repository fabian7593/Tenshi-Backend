import ConfigManager from '@TenshiJS/config/ConfigManager';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { User } from '@TenshiJS/entity/User';
import { Log } from '@TenshiJS/entity/Log';
import UserRepository from '@TenshiJS/builtin/user/repositories/UserRepository';
import { insertLogBackend } from '@TenshiJS/utils/logsUtils';
import { hashPassword } from '@TenshiJS/utils/encryptionUtils';
import { Like } from 'typeorm';
import { describeWithDb, newRunId } from '../support/testEnv';

const run = newRunId();
// The super admin is seeded when the connection starts: removed at the end only if this run created it
const startedAt = new Date(Date.now() - 5000);
const config = ConfigManager.getInstance().getConfig();

describeWithDb('UserRepository, super admin seed and logs against MariaDB', () => {
    let users: UserRepository;

    beforeAll(async () => {
        await Database.getInstance();
        users = new UserRepository();
        await users.ready();
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await ds.getRepository(Log).delete({ class: `IntegrationTest-${run}` });
        await ds.getRepository(User).createQueryBuilder().delete()
            .where('email = :email AND created_date >= :startedAt', { email: config.SUPER_ADMIN.USER_EMAIL, startedAt })
            .execute();
        await Database.closeConnection();
    });

    async function createUser(suffix: string, extra: Partial<User> = {}): Promise<User> {
        return await users.add({
            first_name: 'Test', last_name: suffix, email: `${run}-${suffix}@example.com`,
            password: await hashPassword('Valid#Pass1'), role_code: 'CUSTOMER',
            is_active_from_email: true, account_status: 'active', ...extra
        });
    }

    it('seeds the super admin with SERVER.SUPER_ADMIN_ROLE (A7)', async () => {
        const ds = await Database.getInstance();
        const admin = await ds.getRepository(User).findOne({ where: { email: config.SUPER_ADMIN.USER_EMAIL } });
        expect(admin?.role_code).toBe(config.SERVER.SUPER_ADMIN_ROLE);
        expect(admin?.password).not.toBe(config.SUPER_ADMIN.PASSWORD);
    });

    it('finds active users by email or by user name', async () => {
        await createUser('byemail', { user_name: `${run}-name` });
        expect((await users.getUserByEmail({ email: `${run}-byemail@example.com` }))?.last_name).toBe('byemail');
        expect((await users.getUserByEmail({ user_name: `${run}-name` }))?.last_name).toBe('byemail');
        // The password is selected for the login check
        expect((await users.getUserByEmail({ email: `${run}-byemail@example.com` }))?.password).toMatch(/^\$2[aby]\$/);
    });

    it('A10: never searches by an empty user name', async () => {
        await createUser('emptyname', { user_name: '' as any });
        expect(await users.getUserByEmail({ email: undefined, user_name: '' })).toBeNull();
        expect(await users.getUserByEmail({ user_name: '   ' })).toBeNull();
    });

    it('does not return suspended or pending users for the login', async () => {
        await createUser('suspended', { account_status: 'suspended' });
        await createUser('pending', { account_status: 'pending', is_active_from_email: false });
        expect(await users.getUserByEmail({ email: `${run}-suspended@example.com` })).toBeNull();
        expect(await users.getUserByEmail({ email: `${run}-pending@example.com` })).toBeNull();
        expect((await users.getUserByEmailParam(`${run}-pending@example.com`))?.account_status).toBe('pending');
        expect(await users.getUserByEmailParam(undefined as any)).toBeNull();
    });

    it('writes masked and truncated logs to the database', async () => {
        config.LOG.LOG_DATABASE = true;
        try {
            const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJpZCI6MX0', 'abcdefghij'].join('.');
            await insertLogBackend('method', `IntegrationTest-${run}`, `token ${fakeJwt} password=Secret1! ${'x'.repeat(2000)}`,
                                   500, 'ERROR', null, 'd'.repeat(3000));
        } finally {
            config.LOG.LOG_DATABASE = false;
        }
        const ds = await Database.getInstance();
        const saved = await ds.getRepository(Log).findOne({ where: { class: `IntegrationTest-${run}` } });
        expect(saved).not.toBeNull();
        expect(saved!.message.length).toBeLessThanOrEqual(1000);
        expect(saved!.message).not.toContain('Secret1!');
        expect(saved!.message).not.toContain('eyJhbGciOiJIUzI1NiJ9');
        expect(saved!.data!.length).toBe(2500);
    });
});
