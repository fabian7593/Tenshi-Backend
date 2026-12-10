import { DataSource } from 'typeorm';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { NotificationTypesAndSystem1795478402260 } from '@TenshiJS/migrations/notification/1795478402260-NotificationTypesAndSystem';
import { SeedWelcomeNotification1795478403000 } from '@TenshiJS/migrations/notification/1795478403000-SeedWelcomeNotification';
import { NotificationVersions1795478404400 } from '@TenshiJS/migrations/notification/1795478404400-NotificationVersions';
import { NoticeTexts1795478404550 } from '@TenshiJS/migrations/notification/1795478404550-NoticeTexts';
import { seedSystemNotices } from '@TenshiJS/builtin/notification/utils/NoticeTexts';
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
        // 2.1s: the one of the seed is the English version
        const english = "SELECT subject, is_system FROM notifications WHERE code = 'WELCOME' AND language = 'en'";
        const before = await dataSource.query(english);
        try {
            await dataSource.query("DELETE FROM user_notifications WHERE notification = 'WELCOME' AND user_receive IS NULL").catch(() => undefined);
            if (before.length === 0) {
                await seed.up(runner);
            }
            const versions = (await dataSource.query("SELECT id FROM notifications WHERE code = 'WELCOME'")).length;
            await dataSource.query("UPDATE notifications SET subject = ?, is_system = 0 WHERE code = 'WELCOME' AND language = 'en'", [run + " edited"]);
            await seed.up(runner);
            await seed.up(runner);
            expect(await dataSource.query("SELECT id FROM notifications WHERE code = 'WELCOME'")).toHaveLength(versions);
            const rows = await dataSource.query(english);
            expect(rows).toHaveLength(1);
            expect(rows[0].is_system).toBe(1);
            expect(rows[0].subject).toBe(run + " edited");
        } finally {
            await dataSource.query("UPDATE notifications SET subject = ?, is_system = 1 WHERE code = 'WELCOME' AND language = 'en'", [before[0]?.subject ?? 'Welcome']);
            await runner.release();
        }
    });
});

/*
    2.1s: a template has one version per language. Up keeps every row (the language becomes a supported code), lets a code have several
    languages and gives WELCOME its five versions; down goes back only when nothing would be lost. It can run again.
*/
describeWithDb('migration NotificationVersions (up, down and up again)', () => {
    let dataSource: DataSource;
    const migration = new NotificationVersions1795478404400();
    const noticeTexts = new NoticeTexts1795478404550();
    const insert = (code: string, language: string | null, subject = 's') => dataSource.query(
        "INSERT INTO notifications (code, type, subject, email_message, another_message, notification_message, language) VALUES (?, 'GENERAL', ?, 'm', '', '', ?)",
        [code, subject, language]);
    const languagesOf = async (code: string): Promise<string[]> =>
        (await dataSource.query('SELECT language FROM notifications WHERE code = ? ORDER BY id', [code])).map((row: any) => row.language);

    beforeAll(async () => {
        dataSource = await Database.getInstance();
    });

    afterAll(async () => {
        await dataSource.query('DELETE FROM notifications WHERE code LIKE ?', [`${run}%`]);
        await Database.closeConnection();
    });

    it('2.1r.2: the start leaves each system notice in every language, and the down of NoticeTexts takes back what it added, never a text somebody wrote', async () => {
        const runner = dataSource.createQueryRunner();
        const code = 'ORGANIZATION_REACTIVATED';
        const rows = () => dataSource.query('SELECT language, type, customized, is_system FROM notifications WHERE code = ? ORDER BY language', [code]);
        try {
            await noticeTexts.up(runner);
            await seedSystemNotices(dataSource);
            expect(await rows()).toEqual(['en', 'es', 'ja', 'pt-BR', 'zh-CN'].map(language => ({ language, type: 'SYSTEM', customized: 0, is_system: 1 })));
            // Again: nothing to add
            expect(await seedSystemNotices(dataSource)).toBe(0);
            // The mark is there when the migration runs again
            await dataSource.query("UPDATE notifications SET customized = 1 WHERE code = ? AND language = 'zh-CN'", [code]);
            await noticeTexts.up(runner);
            expect((await rows()).filter((row: any) => row.customized === 1).map((row: any) => row.language)).toEqual(['zh-CN']);

            const oldest = (await dataSource.query('SELECT language FROM notifications WHERE code = ? ORDER BY id LIMIT 1', [code]))[0].language;
            await noticeTexts.down(runner);
            await noticeTexts.down(runner);
            expect((await languagesOf(code)).sort()).toEqual([...new Set([oldest, 'zh-CN'])].sort());
        } finally {
            await dataSource.query("DELETE FROM notifications WHERE code = ? AND language = 'zh-CN'", [code]);
            await noticeTexts.up(runner);
            await seedSystemNotices(dataSource);
            await runner.release();
        }
    });

    it('down refuses while a code has several versions (nothing is deleted for anybody) and up keeps every row', async () => {
        const runner = dataSource.createQueryRunner();
        const welcome = await dataSource.query("SELECT language, subject FROM notifications WHERE code = 'WELCOME' ORDER BY language");
        // The order of a real revert: the newest migration first
        await noticeTexts.down(runner);
        try {
            await insert(`${run}V`, 'en');
            await insert(`${run}V`, 'es');
            await expect(migration.down(runner)).rejects.toThrow(`${run}V`);
            expect(await languagesOf(`${run}V`)).toEqual(['en', 'es']);

            await dataSource.query("DELETE FROM notifications WHERE code = ? AND language = 'es'", [`${run}V`]);
            await migration.down(runner);
            // As before the phase: one row per code, any text as language and none at all
            await expect(insert(`${run}V`, 'es')).rejects.toThrow(/duplicate/i);
            await insert(`${run}M`, 'es-MX');
            await insert(`${run}P`, 'pt', 'olá');
            await insert(`${run}N`, null);
            await insert(`${run}F`, 'fr');

            await migration.up(runner);
            expect(await languagesOf(`${run}M`)).toEqual(['es']);
            expect(await languagesOf(`${run}P`)).toEqual(['pt-BR']);
            expect(await languagesOf(`${run}N`)).toEqual(['en']);
            // A language Tenshi does not have keeps what it says: it is sent only when there is nothing better
            expect(await languagesOf(`${run}F`)).toEqual(['fr']);
            expect((await dataSource.query('SELECT subject FROM notifications WHERE code = ?', [`${run}P`]))[0].subject).toBe('olá');

            await insert(`${run}M`, 'ja');
            await expect(insert(`${run}M`, 'ja')).rejects.toThrow(/duplicate/i);
            // Again: nothing changes
            await migration.up(runner);
            expect(await languagesOf(`${run}M`)).toEqual(['es', 'ja']);
            expect(await dataSource.query("SELECT language, subject FROM notifications WHERE code = 'WELCOME' ORDER BY language")).toEqual(welcome);
        } finally {
            await migration.up(runner);
            await noticeTexts.up(runner);
            await seedSystemNotices(dataSource);
            await runner.release();
        }
    });

    it('the unedited WELCOME has its five versions, each one a notification of the system', async () => {
        const rows = await dataSource.query("SELECT language, subject, is_system FROM notifications WHERE code = 'WELCOME' AND is_deleted = 0");
        const english = rows.find((row: any) => row.language === 'en');
        if (english?.subject !== 'Welcome') return; // edited in this database: the migration leaves it alone
        expect(rows.map((row: any) => row.language).sort()).toEqual(['en', 'es', 'ja', 'pt-BR', 'zh-CN']);
        expect(rows.find((row: any) => row.language === 'ja').subject).toBe('ようこそ');
        expect(rows.every((row: any) => row.is_system === 1)).toBe(true);
    });
});