import { Column, DataSource, Entity, EntityManager, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { ModuleRegistry, moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { PrivacyRegistry } from '@TenshiJS/privacy/PrivacyRegistry';
import { personalPrivacyHandler } from '@TenshiJS/privacy/PersonalRows';
import { assertPersonReferences, isPersonalEntity, TenantReferenceError } from '@TenshiJS/tenancy/TenantReferences';
import { databaseAnswerOf } from '@TenshiJS/errors/DatabaseErrorCodes';

/*
    The entities of defineModule personalEntities: their rows belong to a person (user_id). A row never points to a row of another
    person, and its rows are in the export and the erasure of the account. The metadata is the real one of TypeORM; only the
    answers of the database are made up.
*/

@Entity('unit_personal_subjects')
class Subject {
    @PrimaryGeneratedColumn({ type: 'int' }) id: number;
    @Column({ type: 'varchar', length: 36, nullable: true }) user_id: string | null;
}

@Entity('unit_personal_decks')
class Deck {
    @PrimaryGeneratedColumn({ type: 'int' }) id: number;
    @Column({ type: 'varchar', length: 36, nullable: true }) user_id: string | null;
}

@Entity('unit_personal_cards')
class Card {
    @PrimaryGeneratedColumn({ type: 'int' }) id: number;
    @Column({ type: 'varchar', length: 36, nullable: true }) user_id: string | null;
    @Column({ type: 'int' }) deck_id: number;
    @ManyToOne(() => Deck) @JoinColumn({ name: 'deck_id' }) deck?: Deck;
    @Column({ type: 'int', nullable: true }) subject_id: number | null;
    @ManyToOne(() => Subject) @JoinColumn({ name: 'subject_id' }) subject?: Subject;
}

/** One row per person: the key is the person, and there is no column id. */
@Entity('unit_personal_settings')
class Settings {
    @PrimaryColumn({ type: 'varchar', length: 36 }) user_id: string;
    @Column({ type: 'boolean' }) is_reader: boolean;
}

/** A mark of a person on something: the key is the two columns, and there is no column id. */
@Entity('unit_personal_marks')
class Mark {
    @PrimaryColumn({ type: 'varchar', length: 36 }) user_id: string;
    @PrimaryColumn({ type: 'varchar', length: 20 }) question: string;
}

/** A key kept in an object of its own. */
class PlaceKey {
    @PrimaryColumn({ type: 'varchar', length: 20 }) country: string;
    @PrimaryColumn({ type: 'varchar', length: 20 }) city: string;
}

@Entity('unit_personal_places')
class Place {
    @Column(() => PlaceKey) key: PlaceKey;
    @Column({ type: 'varchar', length: 36 }) user_id: string;
}

moduleRegistry.register(defineModule({ name: 'unit_personal', version: '1', description: 'unit', personalEntities: [Deck, Card] }));

let source: DataSource;
/** The rows of the decks table: id -> person. */
const decks = new Map([[1, 'ana'], [2, 'ana'], [3, 'luis']]);
const count = jest.fn(async (target: unknown, options: any) => {
    expect(target).toBe(Deck);
    return (options.where.id.value as number[]).filter(id => decks.get(Number(id)) === options.where.user_id).length;
});
const manager = () => ({ connection: source, count }) as unknown as EntityManager;

beforeAll(async () => {
    source = new DataSource({ type: 'mariadb', database: 'unit', entities: [Subject, Deck, Card, Settings, Mark, Place] });
    await (source as any).buildMetadatas();
});
beforeEach(() => count.mockClear());

describe('the foreign keys of a row of a person', () => {
    it('accepts the rows of the same person; a table everybody shares is not asked', async () => {
        await assertPersonReferences(manager(), Card, [{ user_id: 'ana', deck_id: 1, subject_id: 9 }, { user_id: 'ana', deck_id: 2 }]);
        expect(count).toHaveBeenCalledTimes(1);
        expect(isPersonalEntity(Deck)).toBe(true);
        expect(isPersonalEntity(Subject)).toBe(false);
    });

    it('refuses the row of another person exactly as an id that does not exist', async () => {
        const failures: unknown[] = [];
        for (const deck_id of [3, 404]) await assertPersonReferences(manager(), Card, [{ user_id: 'ana', deck_id }]).catch(error => failures.push(error));
        expect(failures).toHaveLength(2);
        for (const failure of failures) {
            expect(failure).toBeInstanceOf(TenantReferenceError);
            expect(databaseAnswerOf(failure, ['deck_id'])).toEqual({ status: 'VALIDATIONS', data: { reason: 'invalid_reference' } });
        }
        expect((failures[0] as Error).message).toBe((failures[1] as Error).message);
    });

    it('several people in one call: each row is checked against its own person', async () => {
        await assertPersonReferences(manager(), Card, [{ user_id: 'ana', deck_id: 1 }, { user_id: 'luis', deck_id: 3 }]);
        await expect(assertPersonReferences(manager(), Card, [{ user_id: 'ana', deck_id: 1 }, { user_id: 'luis', deck_id: 2 }])).rejects.toBeInstanceOf(TenantReferenceError);
    });

    it('the changes of a row carry only what changes: the person is the one of the row', async () => {
        await assertPersonReferences(manager(), Card, [{ deck_id: 2 }], 'ana');
        await expect(assertPersonReferences(manager(), Card, [{ deck_id: 3 }], 'ana')).rejects.toBeInstanceOf(TenantReferenceError);
        // Nothing to check: no reference changes, the row has no person, or the table is shared
        count.mockClear();
        await assertPersonReferences(manager(), Card, [{ front: 'x' }], 'ana');
        await assertPersonReferences(manager(), Card, [{ deck_id: 3 }]);
        await assertPersonReferences(manager(), Subject, [{ user_id: 'ana' }]);
        expect(count).not.toHaveBeenCalled();
    });
});

describe('the personal data of the account', () => {
    it('the export has a list per table, and the erasure starts with the children', async () => {
        const calls: unknown[] = [];
        const fake = {
            connection: source,
            find: async (entity: unknown, options: any) => { calls.push(['find', entity, options.where]); return [{ id: 1 }]; },
            delete: async (entity: unknown, where: unknown) => { calls.push(['delete', entity, where]); },
        } as unknown as EntityManager;
        const handler = personalPrivacyHandler('study', [Deck, Card]);
        expect(await handler.export!({ userId: 'ana', manager: fake })).toEqual({ unit_personal_decks: [{ id: 1 }], unit_personal_cards: [{ id: 1 }] });
        await handler.erase!({ userId: 'ana', manager: fake, anonymousId: 'x', afterCommit: () => undefined });
        expect(calls).toEqual([
            ['find', Deck, { user_id: 'ana' }], ['find', Card, { user_id: 'ana' }], ['delete', Card, { user_id: 'ana' }], ['delete', Deck, { user_id: 'ana' }],
        ]);
    });

    it('the rows come in the order of the primary key of their table, which is not always a column id', async () => {
        const orders: Record<string, string> = {};
        const fake = {
            connection: source,
            // TypeORM writes the query of the real options: it refuses a column the entity does not have
            find: async (entity: any, options: any) => {
                const sql = source.createQueryBuilder(entity, 'row').setFindOptions(options).getQuery();
                orders[source.getMetadata(entity).tableName] = sql.split(' ORDER BY ')[1].replace(/`/g, '');
                return [];
            },
        } as unknown as EntityManager;
        const sections = await personalPrivacyHandler('study', [Deck, Settings, Mark, Place]).export!({ userId: 'ana', manager: fake });
        expect(Object.keys(sections as object)).toEqual(['unit_personal_decks', 'unit_personal_settings', 'unit_personal_marks', 'unit_personal_places']);
        expect(orders).toEqual({
            unit_personal_decks: 'row.id ASC',
            unit_personal_settings: 'row.user_id ASC',
            unit_personal_marks: 'row.user_id ASC, row.question ASC',
            unit_personal_places: 'row.keyCountry ASC, row.keyCity ASC',
        });
    });

    it('a module gets the handler without writing it; one of the module with its name takes its place', () => {
        const handlersOf = (definition: object) => {
            const registry = new ModuleRegistry();
            const privacy = new PrivacyRegistry();
            registry.register(defineModule({ name: 'study', version: '1', description: 'x', core: true, ...definition }));
            registry.registerReactions(undefined, undefined, privacy);
            return privacy.list();
        };
        expect(handlersOf({ personalEntities: [Deck, Card] }).map(handler => handler.name)).toEqual(['study']);
        expect(handlersOf({})).toEqual([]);
        const mine = { name: 'study', export: async () => 'mine' };
        expect(handlersOf({ personalEntities: [Deck], privacy: [mine] })).toEqual([mine]);
    });
});
