import { Column, DataSource, Entity, EntityManager, JoinColumn, ManyToOne, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { defineModule } from '@TenshiJS/modules/defineModule';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { assertOwnReferences, TenantReferenceError } from '@TenshiJS/tenancy/TenantReferences';
import { databaseAnswerOf } from '@TenshiJS/errors/DatabaseErrorCodes';

/*
    A row of an organization never points to a row of another one (tenshi/tenancy/TenantReferences.ts). The entities are real
    TypeORM classes and their metadata is the real one; only the count of the database is made up.
*/

@Entity('unit_reference_countries')
class Country {
    @PrimaryGeneratedColumn({ type: 'int' }) id: number;
    @Column({ type: 'varchar', length: 50 }) name: string;
}

@Entity('unit_reference_services')
class Service {
    @PrimaryGeneratedColumn({ type: 'int' }) id: number;
    @Column({ type: 'varchar', length: 36 }) tenant_id: string;
    @OneToMany(() => Visit, visit => visit.service) visits?: Visit[];
}

@Entity('unit_reference_visits')
class Visit {
    @PrimaryGeneratedColumn({ type: 'int' }) id: number;
    @Column({ type: 'varchar', length: 36 }) tenant_id: string;
    @Column({ type: 'int', nullable: true }) service_id: number | null;
    @ManyToOne(() => Service, service => service.visits) @JoinColumn({ name: 'service_id' }) service?: Service;
    @Column({ type: 'int' }) country_id: number;
    @ManyToOne(() => Country) @JoinColumn({ name: 'country_id' }) country?: Country;
}

moduleRegistry.register(defineModule({ name: 'unit_references', version: '1', description: 'unit', tenantEntities: [Service, Visit] }));

const ORG = 'org-a';
let source: DataSource;
/** The rows of the services table: id -> organization. */
const services = new Map([[1, ORG], [2, ORG], [3, 'org-b']]);
const count = jest.fn(async (target: unknown, options: any) => {
    expect(target).toBe(Service);
    return (options.where.id.value as number[]).filter(id => services.get(Number(id)) === options.where.tenant_id).length;
});
const manager = () => ({ connection: source, count }) as unknown as EntityManager;
const check = (...rows: object[]) => assertOwnReferences(manager(), Visit, rows, ORG);

beforeAll(async () => {
    source = new DataSource({ type: 'mariadb', database: 'unit', entities: [Country, Service, Visit] });
    await (source as any).buildMetadatas();
});
beforeEach(() => count.mockClear());

describe('the foreign keys of a row of an organization', () => {
    it('accepts the rows of the same organization, one query for each table', async () => {
        await check({ service_id: 1, country_id: 9 }, { service_id: 2, country_id: 9 }, { service_id: '1', country_id: 9 });
        expect(count).toHaveBeenCalledTimes(1);
    });

    it('refuses the row of another organization exactly as an id that does not exist', async () => {
        const failures: unknown[] = [];
        for (const id of [3, 404]) await check({ service_id: 1 }, { service_id: id }).catch(error => failures.push(error));
        expect(failures).toHaveLength(2);
        for (const failure of failures) {
            expect(failure).toBeInstanceOf(TenantReferenceError);
            expect(databaseAnswerOf(failure, ['service_id'])).toEqual({ status: 'VALIDATIONS', data: { reason: 'invalid_reference' } });
        }
        expect((failures[0] as Error).message).toBe((failures[1] as Error).message);
        // The other row given as an object, not as its id
        await expect(check({ service: { id: 3 } })).rejects.toBeInstanceOf(TenantReferenceError);
    });

    it('asks nothing when the row does not touch a foreign key, empties it, or points to a table everybody shares', async () => {
        await check({ country_id: 3 });
        await check({ service_id: null });
        await check({});
        await assertOwnReferences(manager(), Service, [{ id: 3 }], ORG);
        expect(count).not.toHaveBeenCalled();
    });
});
