import { In, Repository } from 'typeorm';
import { prepareTestEnv } from './testEnv';

prepareTestEnv('e2e');
// The e2e database is only for these tests: the logs written during the run are removed at the end
process.env.TENSHI__LOG__LOG_DATABASE = 'true';
// Many requests in a few seconds from one address: the limiter has its own tests
process.env.TENSHI__SERVER__RATE_LIMIT__ENABLED = 'false';
process.env.TENSHI__SERVER__SIGN_IN_RATE_LIMIT__ENABLED = 'false';
// The limit of the AI routes too (the AI suite turns it on for its own test)
process.env.TENSHI__AI__RATE_LIMIT__ENABLED = 'false';
// The migrations seed the notification WELCOME: without this, every user a suite registers would get a
// user notification and the cleanup of the users would hit its foreign key (the suite of the welcome turns it on)
process.env.TENSHI__NOTIFICATIONS__WELCOME_ENABLED = 'false';
// 2.1p.2: the same for the notices of the life of a subscription (activated, changed, canceled, resumed, ended) and of a refund: most
// billing suites start plans; the suite of these notices turns them on and removes what they wrote
process.env.TENSHI__NOTIFICATIONS__BILLING_UPDATES_ENABLED = 'false';
// The modules of the application are registered by tenshi/app/App.ts (every e2e suite imports it). Not
// here: a suite may point TENSHI_CONFIG to a copy of the configuration before the first import

// 3.1.27: whoever joins a company, loses access to it or runs out of credits is told, in almost every suite. Those notices are nobody's
// test, and their foreign key would stop the cleanup of the users: what a user received or sent goes with it
const deleteRows = Repository.prototype.delete;
Repository.prototype.delete = async function (this: Repository<any>, criteria: any) {
    if (this.metadata.tableName === 'users') {
        const byId = typeof criteria !== 'object' || Array.isArray(criteria);
        const users = await this.createQueryBuilder('user').select('user.id', 'id')
            .where(byId ? { id: In([criteria].flat()) } : criteria).getRawMany<{ id: string }>();
        const ids = users.map(user => user.id);
        if (ids.length > 0) await this.manager.query('DELETE FROM user_notifications WHERE user_receive IN (?) OR user_send IN (?)', [ids, ids]);
    }
    return deleteRows.call(this, criteria);
};
