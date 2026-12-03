import { DataSource } from 'typeorm';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { NotificationTypesAndSystem1795478402260 } from '@TenshiJS/migrations/notification/1795478402260-NotificationTypesAndSystem';
import { SeedWelcomeNotification1795478403000 } from '@TenshiJS/migrations/notification/1795478403000-SeedWelcomeNotification';
import { describeWithDb, newRunId } from '../support/testEnv';

const run = newRunId();

/*
    2.1g: the migration turns notifications.type into a varchar(40) (the data stays) and adds is_system (1 for WELCOME);
    down goes back to the enum and drops is_system. It can run again.
*/
describeWithDb('migration NotificationTypesAndSystem (up, down and up again)', () => {
    let dataSource: DataSource;
    const migration = new NotificationTypesAndSystem1795478402260();

    const columnType = async (column: string): Promise<string | null> => {
        const rows = await dataSource.query(
            "SELECT DATA_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = ?", [column]);
        return rows.length > 0 ? String(rows[0].t).toLowerCase() : null;
    };

    beforeAll(async () => {
        dataSource = await Database.getInstance();
    });

    afterAll(async () => {
        await dataSource.query('DELETE FROM notifications WHERE code LIKE ?', [`${run}%`]);
        await Database.closeConnection();
    });

    it('up: varchar type, is_system column; a second up changes nothing; the rows stay', async () => {
        const runner = dataSource.createQueryRunner();
        try {
            await migration.up(runner);
            expect(await columnType('type')).toBe('varchar');
            expect(await columnType('is_system')).toBe('tinyint');
            await dataSource.query("INSERT INTO notifications (code, type, subject, email_message, another_message, notification_message) VALUES (?, 'GENERAL', 's', 'm', '', '')", [`${run}A`]);
            await dataSource.query("INSERT INTO notifications (code, type, subject, email_message, another_message, notification_message) VALUES (?, 'BILLING', 's', 'm', '', '')", [`${run}B`]);
            await migration.up(runner);
            expect(await columnType('type')).toBe('varchar');
            expect((await dataSource.query('SELECT type FROM notifications WHERE code = ?', [`${run}B`]))[0].type).toBe('BILLING');
        } finally {
            await runner.release();
        }
    });

    it('down: the enum again and no is_system; a type the enum does not know becomes GENERAL; up again', async () => {
        const runner = dataSource.createQueryRunner();
        try {
            await migration.down(runner);
            expect(await columnType('type')).toBe('enum');
            expect(await columnType('is_system')).toBeNull();
            expect((await dataSource.query('SELECT type FROM notifications WHERE code = ?', [`${run}A`]))[0].type).toBe('GENERAL');
            expect((await dataSource.query('SELECT type FROM notifications WHERE code = ?', [`${run}B`]))[0].type).toBe('GENERAL');
            // down again: nothing to drop
            await migration.down(runner);
            await migration.up(runner);
            expect(await columnType('type')).toBe('varchar');
            expect(await columnType('is_system')).toBe('tinyint');
        } finally {
            await runner.release();
        }
    });

    it('up marks WELCOME as a notification of the system', async () => {
        const runner = dataSource.createQueryRunner();
        // The seed migration already created it: this test only unmarks it and runs the migration again
        const existed = (await dataSource.query("SELECT id FROM notifications WHERE code = 'WELCOME'")).length > 0;
        try {
            if (existed) await dataSource.query("UPDATE notifications SET is_system = 0 WHERE code = 'WELCOME'");
            else await dataSource.query("INSERT INTO notifications (code, type, subject, email_message, another_message, notification_message) VALUES ('WELCOME', 'GENERAL', 's', 'm', '', '')");
            await migration.up(runner);
            expect((await dataSource.query("SELECT is_system FROM notifications WHERE code = 'WELCOME'"))[0].is_system).toBe(1);
        } finally {
            if (!existed) await dataSource.query("DELETE FROM notifications WHERE code = 'WELCOME'");
            await runner.release();
        }
    });

    it('2.1h seed: WELCOME exists after the migrations, a second run changes nothing and an edited one is kept', async () => {
        const seed = new SeedWelcomeNotification1795478403000();
        const runner = dataSource.createQueryRunner();
        const before = await dataSource.query("SELECT subject, is_system FROM notifications WHERE code = 'WELCOME'");
        try {
            await dataSource.query("DELETE FROM user_notifications WHERE notification = 'WELCOME' AND user_receive IS NULL").catch(() => undefined);
            if (before.length === 0) {
                await seed.up(runner);
            }
            await dataSource.query("UPDATE notifications SET subject = ?, is_system = 0 WHERE code = 'WELCOME'", [run + " edited"]);
            await seed.up(runner);
            await seed.up(runner);
            const rows = await dataSource.query("SELECT subject, is_system FROM notifications WHERE code = 'WELCOME'");
            expect(rows).toHaveLength(1);
            expect(rows[0].is_system).toBe(1);
            expect(rows[0].subject).toBe(run + " edited");
        } finally {
            await dataSource.query("UPDATE notifications SET subject = ?, is_system = 1 WHERE code = 'WELCOME'", [before[0]?.subject ?? 'Welcome']);
            await runner.release();
        }
    });
});