import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { Express } from 'express';
import { In, Like } from 'typeorm';
import ConfigManager from '@TenshiJS/config/ConfigManager';
import { createApp } from '@TenshiJS/app/App';
import { User } from '@TenshiJS/entity/User';
import { AuditLog } from '@TenshiJS/entity/AuditLog';
import { Database } from '@TenshiJS/persistance/TypeORMConnection';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { planFeature, writeModule } from '../../automation/ModuleGenerator';
import { parseSpec } from '../../automation/Spec';
import { describeWithDb, newRunId } from '../support/testEnv';
import { signAccessToken } from '../support/http';

/*
    The tables of a person ("personal" of the generator), end to end: a deck and its cards, written to a folder of .tmp-test and
    registered like a real module.
      1. the tests the generator wrote for both tables are loaded here, so they run (and pass): one of them has two people;
      2. the grants of a new database: the admin has every row, the client its own;
      3. a client never reaches what is not its own: not by its id, a filter, a list, the body, nor the deck of another person;
      4. the export of an account has its rows and only them, and the erasure takes them and leaves the ones of the others.
*/

const ROOT = path.resolve(__dirname, '../..');
const config = ConfigManager.getInstance().getConfig();
const run = newRunId();
const OUT = path.join(ROOT, '.tmp-test', `personal-${run}`);
const TABLES = ['gen_cards', 'gen_decks'];
const feature = parseSpec({
    module: 'genstudy', description: 'Decks and cards of each person', personal: true,
    tables: [{ name: 'GenDeck', fields: ['title:string'] }, { name: 'GenCard', fields: ['front:string', 'answer:text?', 'points:int?'] }],
    relations: [{ type: '1-N', parent: 'GenDeck', child: 'GenCard', field: 'deck_id' }],
    endpoints: [{ table: 'GenCard', name: 'review', method: 'PATCH', grantTo: ['admin', 'client'], body: ['id:int'] }],
});
const supportDir = path.relative(OUT, path.join(ROOT, 'test', 'support')).split(path.sep).join('/');
const files = planFeature(feature, { imports: 'relative', supportDir, migrationId: Date.now() }, 'app');
writeModule(OUT, files);
const at = (id: string, table?: string) => path.join(OUT, files.find(file => file.id === id && (table === undefined || file.table === table))!.file);

// Registered before anything opens the database: its entities and its migration folder (the temporary one)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const generated = require(at('module'))['genstudyModule'];
moduleRegistry.register({ ...generated, migrations: [path.dirname(at('migration'))] });

/** Removes what the generated module leaves in the database. */
async function cleanRegistry(): Promise<void> {
    if (process.env.TENSHI_TEST_DB_AVAILABLE !== '1') return;
    const ds = await Database.getInstance();
    for (const pattern of ['gen_deck.%', 'gen_card.%']) {
        await ds.query('DELETE FROM role_permissions WHERE permission_id IN (SELECT id FROM permissions WHERE code LIKE ?)', [pattern]);
        await ds.query('DELETE FROM permissions WHERE code LIKE ?', [pattern]);
    }
    await ds.query('DELETE FROM tenshi_modules WHERE name = ?', [feature.folder]);
    for (const table of TABLES) await ds.query(`DROP TABLE IF EXISTS \`${table}\``);
    await ds.query('DELETE FROM tenshi_migrations WHERE name LIKE ?', ['Genstudy%']);
    await Database.closeConnection();
}

beforeAll(cleanRegistry);
afterAll(async () => {
    await cleanRegistry();
    fs.rmSync(OUT, { recursive: true, force: true });
});

// The tests the generator wrote for the two tables
for (const table of ['GenDeck', 'GenCard']) {
    for (const id of ['unitTest', 'integrationTest', 'e2eTest']) {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        require(at(id, table));
    }
}

describeWithDb('e2e: the rows of each person', () => {
    let app: Express;
    const people: Record<string, User> = {};
    const api = () => request(app);
    const as = (who: string, role = config.ROLES.CLIENT_ROLE) => ({
        authorization: `Bearer ${signAccessToken({ id: String(people[who].id), email: people[who].email, role })}`, 'x-api-key': config.SERVER.SECRET_API_KEY,
    });
    const add = (who: string, table: string, body: object) => api().post(`/${table}/add`).set(as(who)).send(body);
    const list = async (who: string, table: string, query: object = {}, role?: string) =>
        (await api().get(`/${table}/get_all`).query({ page: 1, size: 100, ...query }).set(as(who, role))).body.data as any[];

    beforeAll(async () => {
        app = await createApp();
        const ds = await Database.getInstance();
        for (const [name, role] of [['ana', config.ROLES.CLIENT_ROLE], ['luis', config.ROLES.CLIENT_ROLE], ['admin', config.ROLES.ADMIN_ROLE]]) {
            people[name] = await ds.getRepository(User).save(Object.assign(new User(), {
                email: `${run}-${name}@example.com`, first_name: name, last_name: 'Example', password: 'not-used-in-this-test',
                role_code: role, account_status: 'active', is_active_from_email: true,
            }));
        }
    });

    afterAll(async () => {
        const ds = await Database.getInstance();
        const ids = Object.values(people).map(person => String(person.id));
        for (const table of TABLES) await ds.query(`DELETE FROM \`${table}\` WHERE user_id IN (?)`, [ids]);
        await ds.getRepository(AuditLog).delete({ actor_id: In(ids) } as any);
        await ds.getRepository(User).delete({ email: Like(`${run}-%`) });
        await Database.closeConnection();
    });

    it('a new database gives the client its own rows and the admin every row', async () => {
        const ds = await Database.getInstance();
        const grants = await ds.query(
            `SELECT r.system_key AS role, p.code, rp.scope FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
              WHERE p.code LIKE 'gen_card.%' AND r.system_key IN ('admin', 'client') ORDER BY p.code, r.system_key`);
        const actions = ['create', 'delete', 'get_all', 'get_by_id', 'review', 'update'];
        expect(grants.map((row: any) => [row.code, row.role, row.scope])).toEqual(
            actions.flatMap(action => [[`gen_card.${action}`, 'admin', 'all'], [`gen_card.${action}`, 'client', 'own']]));
    });

    it('nobody reaches the rows of another person: by id, by a filter, by the body or through a deck', async () => {
        const deck = (await add('ana', 'gendeck', { title: 'Biology' })).body.data;
        const other = (await add('luis', 'gendeck', { title: 'History' })).body.data;
        const card = await add('ana', 'gencard', { front: 'Cell', deck_id: deck.id });
        expect(card.status).toBe(200);
        const id = card.body.data.id;

        // The person of a row is who creates it, whatever the body says
        const forged = await add('luis', 'gencard', { front: 'Rome', deck_id: other.id, user_id: String(people.ana.id) });
        if (forged.status === 200) expect(String(forged.body.data.user_id)).toBe(String(people.luis.id));
        expect((await list('ana', 'gencard')).map(row => row.id)).toEqual([id]);

        for (const query of [{}, { user_id: String(people.ana.id) }, { deck_id: deck.id }, { q: 'Cell' }, { front: 'Cell' }]) {
            const answer = await api().get('/gencard/get_all').query({ page: 1, size: 100, ...query }).set(as('luis'));
            expect(((answer.body.data ?? []) as any[]).map?.(row => row.id) ?? []).not.toContain(id);
        }

        // The deck of another person: the same answer as a deck that does not exist, when it is created and when it is moved
        const crossed = await add('luis', 'gencard', { front: 'Mine', deck_id: deck.id });
        const missing = await add('luis', 'gencard', { front: 'Mine', deck_id: 2_000_000_000 });
        expect(crossed.status).toBe(400);
        expect({ ...crossed.body, data: crossed.body.data?.reason }).toEqual({ ...missing.body, data: missing.body.data?.reason });
        const moved = await api().put('/gencard/edit').query({ id }).set(as('ana')).send({ deck_id: other.id });
        expect(moved.status).toBe(400);
        // A row never changes of person
        await api().put('/gencard/edit').query({ id }).set(as('ana')).send({ front: 'Cell 2', user_id: String(people.luis.id) });
        expect((await list('ana', 'gencard')).map(row => row.id)).toEqual([id]);

        // The admin sees the ones of everybody
        expect((await list('admin', 'gencard', {}, config.ROLES.ADMIN_ROLE)).map(row => String(row.user_id))).toEqual(expect.arrayContaining([String(people.ana.id)]));
    });

    it('the export has the rows of the person and only them, and closing the account takes them', async () => {
        const mine = await api().get('/privacy/export').set(as('ana'));
        expect(mine.status).toBe(200);
        const text = JSON.stringify(mine.body);
        expect(text).toContain('Biology');
        expect(text).toContain('gen_cards');
        expect(text).not.toContain('History');

        const ds = await Database.getInstance();
        const handler = (await import('@TenshiJS/privacy/PrivacyRegistry')).privacyRegistry.list().find(item => item.name === 'genstudy')!;
        await ds.transaction(manager => handler.erase!({ userId: String(people.ana.id), manager, anonymousId: 'x', afterCommit: () => undefined }));
        const left = await ds.query('SELECT user_id FROM gen_decks WHERE user_id IN (?)', [[String(people.ana.id), String(people.luis.id)]]);
        expect(left.map((row: any) => String(row.user_id))).toEqual([String(people.luis.id)]);
        expect(await ds.query('SELECT id FROM gen_cards WHERE user_id = ?', [String(people.ana.id)])).toEqual([]);
    });
});
