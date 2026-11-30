/*
    The contract of a repository: the only layer that talks to the database.
*/
import { structPagination } from 'tenshi/objects/BodyResObject';
import { FindManyOptions} from 'tenshi/generics/index';
import { EntityManager, SelectQueryBuilder } from 'typeorm';

interface IGenericRepository {

    add(entity: any): Promise<any>;

    /**
     * Updates the row [id] inside the optional scope [options] (only its where is used).
     * Returns null, and changes nothing, when the row is not found in that scope.
     */
    update(id: number|string, newData: Partial<any>, hasLogicalDeleted : boolean, options?: FindManyOptions | null): Promise<any | null>;

    /** Deletes the row [id] inside the optional scope; null (nothing deleted) when it is not found. */
    remove(id: number|string, options?: FindManyOptions | null): Promise<any | null>;
    removeByOptions(options: FindManyOptions | null): Promise<any>;
    /** Marks the row [id] as deleted inside the optional scope; null when it is not found. */
    logicalRemove(id: number|string, options?: FindManyOptions | null): Promise<any | null>;

    findByOptions(hasLogicalDeleted: boolean, isFindAll : boolean, options: FindManyOptions | null): Promise<any | undefined>;
    findById(id: number|string, hasLogicalDeleted: boolean, options?: FindManyOptions | null): Promise<any | undefined>;
    findByCode(code: string, hasLogicalDeleted: boolean, options?: FindManyOptions | null): Promise<any | undefined>;
    findAll(hasLogicalDeleted: boolean, options: FindManyOptions | null, page: number, size: number): Promise<any[] | null>;
    count(hasLogicalDeleted: boolean, options: FindManyOptions | null, page: number, size: number): Promise<structPagination | null>;

    createQueryBuilder(alias: string): SelectQueryBuilder<any>;

    /**
     * Optional (GenericRepository has it): update() that also returns the row before the change,
     * used by the audit to tell what changed. Repositories without it are audited without the old values.
     */
    updateWithChanges?(id: number|string, newData: Partial<any>, hasLogicalDeleted: boolean,
                       options?: FindManyOptions | null): Promise<{ before: any; after: any } | null>;

    /**
     * Optional (GenericRepository has it): a copy of the repository that works inside the
     * transaction of [manager] (see tenshi/persistance/Transaction.ts).
     */
    withManager?(manager: EntityManager): IGenericRepository;
}

export default IGenericRepository;
