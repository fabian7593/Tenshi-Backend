import { structPagination } from 'tenshi/objects/BodyResObject';
import { ConstMessages } from 'tenshi/consts/Const';
import { assertNotProbing } from 'tenshi/openapi/RouteProbe';
import { EntityTarget, EntityManager, FindOneOptions, FindManyOptions, Database, Repository} from 'tenshi/generics/index';
import IGenericRepository from "tenshi/generics/Repository/IGenericRepository";
import { DataSource, FindOptionsWhere, SelectQueryBuilder } from 'typeorm';
import { ColumnMetadata } from 'typeorm/metadata/ColumnMetadata';
import { fromVectorValue, toVectorText, vectorSql, VectorValidationError } from 'tenshi/persistance/Vector/VectorSupport';
import { VectorDistance } from 'tenshi/persistance/MigrationHelpers';
import { currentTransaction } from 'tenshi/persistance/TransactionScope';
import { isMultiTenant } from 'tenshi/tenancy/Tenancy';
import { requiredTenant } from 'tenshi/tenancy/TenantContext';
import { entityNameOf, tenantColumnOf } from 'tenshi/tenancy/TenantEntities';
import { assertOwnReferences, assertPersonReferences } from 'tenshi/tenancy/TenantReferences';
import { assertFieldValues } from 'tenshi/entity/FieldValues';

/*
    The repository every module uses: find, save, count and delete one entity, inside the transaction of the request and only in
    the company of the token (multi-tenant). An id that is not a UUID, where the ids are UUIDs, is "not found", never a database error.
*/

const UUID_SHAPE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NO_ROW_UUID = "00000000-0000-0000-0000-000000000000";

/** Options of GenericRepository.findNearest. */
export interface NearestOptions {
    /** Property name of the VECTOR column */
    column: string;
    /** The query vector (same dimensions as the column) */
    vector: number[];
    /** How many neighbours (default 10) */
    limit?: number;
    /** Largest limit accepted (default 1000; the routes pass VECTOR.MAX_LIMIT) */
    maxLimit?: number;
    /** Where of TypeORM (equality objects, In(), Like()...), e.g. the owner scope of the route */
    filters?: FindOptionsWhere<any> | FindOptionsWhere<any>[];
    /** Must be the DISTANCE of the vector index for MariaDB to use it. Default cosine */
    distance?: VectorDistance;
    /** Skip logically deleted rows (is_deleted = 0) */
    hasLogicalDeleted?: boolean;
}

/** A row of findNearest. */
export interface NearestResult {
    entity: any;
    distance: number;
}

/*
    This class have the Connection to DB with ORM &&
    This class have all the necessary and generic methods some of gets,
    update, delete, logical delete, and add

    Scoped mutations (update, remove, logicalRemove): the optional `options` argument restricts
    the row that can be changed. Only its `where` is used (never skip/take/order), combined with
    the id. The row is first searched inside that scope: when it is not found nothing is changed
    and null is returned (the controllers answer 404). This closes IDOR holes: a route can limit
    mutations to rows of the user, tenant or state it wants, and changing the id in the URL does
    not reach rows outside the scope.

    Multi-tenant (TENANCY.MODE = "multi"): the rows of a tenant entity (defineModule
    tenantEntities) belong to one organization, and every generic method keeps to the organization
    of the request (tenshi/tenancy/TenantContext.ts):
      - reads, counts, updates and deletes add "<tenant column> = <organization>" to their scope, so
        a row of another organization is "not found" (the routes answer 404, never 403);
      - add() writes the organization itself (a value sent in the body is overwritten) and update()
        never changes it;
      - a foreign key to another tenant entity must name a row of the same organization: add() and
        update() refuse any other id as one that does not exist (tenshi/tenancy/TenantReferences.ts);
      - with no organization in the context they throw TenantRequiredError (fail closed);
        withoutTenant() is the only way to reach every organization.
    In single mode, and for the entities shared by every organization, none of this runs. A
    repository that writes its own queries (getRepository(), query()) adds tenantWhere() itself.
*/

type WhereObject = Record<string, any>;

/** [where] (one condition, or a list of alternatives) with "is_deleted = 0" in every alternative. */
function notDeleted(where: any): any {
    return Array.isArray(where) ? where.map(alternative => ({ ...alternative, is_deleted: 0 })) : { ...where, is_deleted: 0 };
}

export default  class GenericRepository implements IGenericRepository{

    //the ds to get it on hereby
    private dataSource: DataSource;

    /** The engine of the database (DB.TYPE), for the little SQL that no translation covers: vectors and the search of words. */
    protected engine(): string {
        return String(this.dataSource.options.type);
    }

    //This is the dynamic object for entitie DB
    private entityTarget: EntityTarget<any>;

    //this variable is for do dynamic crud, sending the specific entity target
    private entityManager: EntityManager;

    //this variable is protected, because we need to use it on hereby classes
    //to do specific CRUDS, to specifics repositories
    private repository: Repository<any>;

    //resolves when the data source is ready (the connection is a singleton initialized at startup)
    private readyPromise: Promise<void>;

    //the constructor method init the Singleton of DB connection and send it the entity target
    constructor(entityTarget: EntityTarget<any>) {
        this.entityTarget = entityTarget;
        this.readyPromise = this.initialize();
        // An initialization error is reported by the first method that awaits ready()
        this.readyPromise.catch(() => undefined);
    }


    private async initialize() {
        this.dataSource = await Database.getInstance();
        this.repository = this.dataSource.getRepository(this.entityTarget);
        this.entityManager = this.dataSource.manager;
    }

    /** Resolves when the repository can be used. */
    public ready(): Promise<void> {
        assertNotProbing("A repository");
        return this.readyPromise;
    }

    /**
     * A copy of this repository that reads and writes through [manager], the manager of a
     * transaction (see tenshi/persistance/Transaction.ts):
     *
     *     await withTransaction(async (manager) => {
     *         await userRepository.withManager(manager).update(id, { role_code: "ADMIN" }, false);
     *         await otherRepository.withManager(manager).add(row);
     *     });
     *
     * The copy keeps the class (UserRepository stays a UserRepository with its own methods); the
     * original repository is not changed and keeps working outside the transaction.
     */
    public withManager(manager: EntityManager): this {
        if (!manager || typeof manager.getRepository !== "function") {
            throw new Error("withManager needs the EntityManager of a transaction (withTransaction(async (manager) => ...))");
        }
        const copy = Object.create(Object.getPrototypeOf(this));
        Object.assign(copy, this);
        copy.entityManager = manager;
        copy.boundManager = manager;
        copy.dataSource = manager.connection;
        copy.repository = manager.getRepository(this.entityTarget);
        copy.readyPromise = Promise.resolve();
        return copy;
    }

    //the manager given with withManager (null in a repository that was not bound to one)
    private boundManager: EntityManager | null = null;

    /**
     * The EntityManager of the next query:
     *  1. the one given with withManager();
     *  2. else the transaction in course, when the code runs inside withTransaction() or a route
     *     built with .transactional() (see tenshi/persistance/TransactionScope.ts);
     *  3. else the manager of the connection (every query on its own).
     */
    protected activeManager(): EntityManager {
        assertNotProbing("A repository");
        if (this.boundManager) {
            return this.boundManager;
        }
        const transaction = currentTransaction();
        if (transaction !== null && transaction.manager.connection === this.dataSource) {
            return transaction.manager;
        }
        return this.entityManager;
    }

    /** The EntityManager this repository uses now (the transaction's one inside a transaction). */
    public async getEntityManager(): Promise<EntityManager> {
        await this.ready();
        return this.activeManager();
    }

     /**
     * Getter and Setters
     */
     public getRepository(): Repository<any> {
        const manager = this.activeManager();
        return manager && manager !== this.entityManager ? manager.getRepository(this.entityTarget) : this.repository;
    }

    public getDataSource(): DataSource {
        return this.dataSource;
    }

    public setDataSource(dataSource: DataSource) {
         this.dataSource = dataSource;
    }

    public getEntityTarget(): EntityTarget<any> {
        return this.entityTarget;
    }

    /** Whether the entity has the column (property) [propertyName]. */
    protected hasColumn(propertyName: string): boolean {
        try {
            return this.dataSource.getMetadata(this.entityTarget).findColumnWithPropertyName(propertyName) !== undefined;
        } catch {
            return false;
        }
    }

    /**
     * [id] as the database can look for it. A text that is not a UUID makes the database fail (500) when the ids are UUIDs:
     * the empty one is searched instead, which no row has, so the answer is "not found".
     */
    private searchableId(id: number | string): number | string {
        const generated = this.dataSource.getMetadata(this.entityTarget).primaryColumns?.[0]?.generationStrategy === "uuid";
        return generated && !UUID_SHAPE.test(String(id)) ? NO_ROW_UUID : id;
    }

    /**
     * The `where` of a scoped mutation: the conditions of [options] (only its where),
     * the id, and is_deleted = 0 when [onlyNotDeleted]. An array where (OR) gets the id
     * and the logical delete condition in each of its branches.
     */
    protected buildScopedWhere(id: number | string,
                               options: FindManyOptions | null | undefined,
                               onlyNotDeleted: boolean): WhereObject | WhereObject[] {
        const extra: WhereObject = { id: this.searchableId(id) };
        if (onlyNotDeleted) {
            extra.is_deleted = 0;
        }
        // Multi-tenant: only a row of the organization of the request
        return this.withTenantWhere(this.mergeWhere(options?.where, extra));
    }

    /** [where] (an object, or an OR list of objects) with the conditions of [extra] in every branch. */
    private mergeWhere(where: any, extra: WhereObject): WhereObject | WhereObject[] {
        if (Array.isArray(where)) {
            return where.length > 0 ? where.map((branch: WhereObject) => ({ ...branch, ...extra })) : extra;
        }
        if (where !== null && typeof where === 'object') {
            return { ...where, ...extra };
        }
        return extra;
    }

    //*************************************** */
    //   Multi-tenant
    //*************************************** */

    /** The tenant column of this entity in multi-tenant mode, or null (single mode, or a shared entity). */
    protected tenantColumn(): string | null {
        return isMultiTenant() ? tenantColumnOf(this.entityTarget) : null;
    }

    /**
     * The condition of the organization of the request ({ tenant_id: "<id>" }), or null when nothing
     * is filtered (single mode, a shared entity, inside withoutTenant). Throws TenantRequiredError
     * when the rows belong to an organization and none was chosen.
     */
    public tenantWhere(): WhereObject | null {
        const column = this.tenantColumn();
        if (column === null) {
            return null;
        }
        const organizationId = requiredTenant(entityNameOf(this.entityTarget));
        return organizationId === null ? null : { [column]: organizationId };
    }

    /** [where] with the condition of the organization (in each branch of an OR list); as it was when nothing is filtered. */
    protected withTenantWhere(where: any): any {
        const tenant = this.tenantWhere();
        if (tenant === null) {
            return where;
        }
        return this.mergeWhere(where, tenant);
    }

    /** A copy of [options] whose where keeps to the organization of the request. */
    private withTenantOptions(options: FindManyOptions): FindManyOptions {
        const where = this.withTenantWhere(options.where);
        return where === options.where ? options : { ...options, where };
    }

    /** The new row(s) [entity] with the organization of the request in the tenant column (the body never chooses it). */
    private withTenantValue(entity: any): any {
        const tenant = this.tenantWhere();
        if (tenant === null || entity === null || typeof entity !== 'object') {
            return entity;
        }
        if (Array.isArray(entity)) {
            return entity.map(item => Object.assign(item, tenant));
        }
        return Object.assign(entity, tenant);
    }

    /**
     * Adds a new entity to the database.
     *
     * @param {any} entity - The entity to be added.
     * @return {Promise<any>} - The saved entity.
     * @throws {Error} - If there was an error while adding the entity.
     */
    async add(entity: any): Promise<any> {
        await this.ready();
        // Save the entity to the database and return the saved entity (multi-tenant: in the
        // organization of the request)
        const tenant = this.tenantWhere();
        const rows = Array.isArray(entity) ? entity : [entity];
        // A value its field does not accept (an unknown option, a day that does not exist) answers 400 with the field
        await assertFieldValues(this.activeManager(), this.entityTarget, rows);
        if (tenant !== null) {
            await assertOwnReferences(this.activeManager(), this.entityTarget, rows, Object.values(tenant)[0]);
        }
        await assertPersonReferences(this.activeManager(), this.entityTarget, rows);
        return await this.activeManager().save(this.entityTarget, this.withTenantValue(entity));
    }


    /**
     * Updates an entity in the database by its ID, inside an optional scope.
     *
     * @param {number|string} id - The ID of the entity to be updated.
     * @param {Partial<any>} newData - The new data to update the entity with.
     * @param {boolean} hasLogicalDeleted - Only rows not logically deleted can be updated (and are returned).
     * @param {FindManyOptions | null} options - Optional scope: only its `where` is used.
     * @return {Promise<any | null>} The updated entity, or null if it was not found in the scope.
     * @throws {Error} If there was an error while updating the entity.
     */
    async update(id: number|string,
                 newData: Partial<any>,
                 hasLogicalDeleted : boolean,
                 options: FindManyOptions | null = null): Promise<any | null> {
        const result = await this.updateWithChanges(id, newData, hasLogicalDeleted, options);
        return result === null ? null : result.after;
    }

    /**
     * The same as update(), but it also returns the row as it was before the change, so the caller
     * can tell what changed (the audit of GenericService uses it).
     *
     * @return {Promise<{ before: any, after: any } | null>} null when the row is not in the scope.
     */
    async updateWithChanges(id: number|string,
                            newData: Partial<any>,
                            hasLogicalDeleted : boolean,
                            options: FindManyOptions | null = null): Promise<{ before: any; after: any } | null> {
        await this.ready();

        const where = this.buildScopedWhere(id, options, hasLogicalDeleted);

        // The row must exist inside the scope before anything is changed
        const existing = await this.activeManager().findOne(this.entityTarget, { where } as FindOneOptions);
        if (existing === null || existing === undefined) {
            return null;
        }

        // Never change the primary key (nor, multi-tenant, the organization) through the body
        const data: any = { ...newData };
        delete data.id;
        const tenantColumn = this.tenantColumn();
        if (tenantColumn !== null) {
            delete data[tenantColumn];
        }

        if (Object.keys(data).some(key => data[key] !== undefined)) {
            const tenant = this.tenantWhere();
            await assertFieldValues(this.activeManager(), this.entityTarget, [data], existing);
            if (tenant !== null) {
                await assertOwnReferences(this.activeManager(), this.entityTarget, [data], Object.values(tenant)[0]);
            }
            await assertPersonReferences(this.activeManager(), this.entityTarget, [data], existing.user_id);
            // Update by the primary key of the row found inside the scope
            await this.activeManager().update(this.entityTarget, existing.id, data);
        }

        // Find and return the updated entity
        const after = await this.activeManager().findOne(this.entityTarget, { where: { id: existing.id } } as FindOneOptions);
        return { before: existing, after };
    }


    /**
     * Removes an entity from the database by its ID, inside an optional scope.
     * Nothing is deleted when the row is not found in the scope.
     *
     * @param {number|string} id - The ID of the entity to be removed.
     * @param {FindManyOptions | null} options - Optional scope: only its `where` is used.
     * @return {Promise<any | null>} The entity that was removed, or null if it was not found.
     * @throws {Error} If there was an error while deleting the entity.
     */
    async remove(id: number|string, options: FindManyOptions | null = null): Promise<any | null> {
        await this.ready();

        const where = this.buildScopedWhere(id, options, false);
        const entity = await this.activeManager().findOne(this.entityTarget, { where } as FindOneOptions);

        // Delete only what was found inside the scope (before, it deleted by id anyway)
        if (entity === null || entity === undefined) {
            return null;
        }

        const result = await this.activeManager().delete(this.entityTarget, entity.id);
        // Another request deleted it in between: it is deleted once
        return result?.affected === 0 ? null : entity;
    }


    async removeByOptions(options: FindManyOptions | null): Promise<any> {
        await this.ready();

        const whereCondition = options?.where;
        if (whereCondition === undefined || whereCondition === null ||
            (typeof whereCondition === 'object' && !Array.isArray(whereCondition) && Object.keys(whereCondition).length === 0)) {
            // A delete without conditions would empty the whole table
            throw new Error("removeByOptions needs a where condition");
        }
        return await this.activeManager().delete(this.entityTarget, this.withTenantWhere(whereCondition));
    }


    /**
     * Logically remove an entity by its ID, inside an optional scope.
     *
     * This function updates the "is_deleted" property of the entity to true,
     * indicating that the entity is logically deleted.
     *
     * @param {number|string} id - The ID of the entity to be logically removed.
     * @param {FindManyOptions | null} options - Optional scope: only its `where` is used.
     * @return {Promise<any | null>} The entity that was logically removed, or null if it was not found
     *                               in the scope (or was already deleted).
     * @throws {Error} If the entity does not have an "is_deleted" property.
     */
    async logicalRemove(id: number|string, options: FindManyOptions | null = null): Promise<any | null> {
        await this.ready();

        if (!this.hasColumn("is_deleted")) {
            throw new Error(ConstMessages.ERROR_NOT_HAVE_IS_DELETED);
        }

        const where = this.buildScopedWhere(id, options, true);
        const entity = await this.activeManager().findOne(this.entityTarget, { where } as FindOneOptions);

        if (entity === null || entity === undefined) {
            return null;
        }

        const result = await this.activeManager().update(this.entityTarget, { id: entity.id, is_deleted: 0 } as any, { is_deleted: true } as any);
        // Another request deleted it in between: it is deleted once
        if (result?.affected === 0) return null;
        entity["is_deleted"] = true;
        return entity;
    }

    /**
     * Find an entity by its ID.
     *
     * @param {number} id - The ID of the entity.
     * @param {boolean} hasLogicalDeleted - Whether the entity is logical deleted.
     * @return {Promise<any>} The entity found.
     * @throws {Error} If the entity is not found.
     */
    async findById(id: number|string,
                   hasLogicalDeleted : boolean,
                   options: FindManyOptions | null = {}): Promise<any> {
        await this.ready();

        const finalOptions: FindManyOptions = options !== null ? { ...options } : {};

        // Prepare the options for the entity manager's findOne method
        finalOptions.where = {
            ...finalOptions.where,
            id : this.searchableId(id)
        };

        // If the entity is supposed to be logical deleted, add the filter for it
        if(hasLogicalDeleted){
            finalOptions.where = {
                ...finalOptions.where,
                is_deleted: 0
            };
        }

        // Find the entity by ID (multi-tenant: only in the organization of the request)
        return await this.activeManager().findOne(this.entityTarget, this.withTenantOptions(finalOptions));
    }


    /**
     * Find an entity by its code.
     *
     * @param {string} code - The code of the entity.
     * @param {boolean} hasLogicalDeleted - Whether the entity is logical deleted.
     * @return {Promise<any | undefined>} The entity found, or undefined if not found.
     */
    async findByCode(code: string,
                     hasLogicalDeleted : boolean,
                     options: FindManyOptions | null = {}): Promise<any | undefined> {
        await this.ready();

        // Set up the options for finding the entity
        const finalOptions: FindManyOptions = options !== null ? { ...options } : {};
        finalOptions.where = {
            ...finalOptions.where,
            code : code
        };

        // If the entity is supposed to be logical deleted, add the filter for it
        if(hasLogicalDeleted){
            finalOptions.where = {
                ...finalOptions.where,
                is_deleted: 0
            };
        }

        // Find the entity with the specified code (multi-tenant: only in the organization of the request)
        return await this.activeManager().findOne(this.entityTarget, this.withTenantOptions(finalOptions));
    }

    /**
     * Find all entities.
     *
     * @param {boolean} hasLogicalDeleted - Whether the entities are logical deleted.
     * @param {number} [page=1] - The page number.
     * @param {number} [size=3000] - The number of entities per page.
     * @return {Promise<any[] | null>} The entities found.
     */
    async findAll(hasLogicalDeleted: boolean, options: FindManyOptions | null = {},
                  page: number = 1, size: number = 300000): Promise<any[] | null> {
        await this.ready();

        // Calculate the offset based on the page and size
        const safePage = Number.isFinite(page) && page > 0 ? page : 1;
        const safeSize = Number.isFinite(size) && size > 0 ? size : 300000;
        const offset = (safePage - 1) * safeSize;

        const finalOptions: FindManyOptions = options !== null ? { ...options } : {};

        // If logical deletion is required, set the where clause (in every alternative of a list of conditions)
        if(hasLogicalDeleted){
            finalOptions.where = notDeleted(finalOptions.where);
        }

        // Set the skip and take options for pagination
        finalOptions.skip = offset;
        finalOptions.take = safeSize;

        // Find entities using the entity manager (multi-tenant: only the organization of the request)
        return await this.activeManager().find(this.entityTarget, this.withTenantOptions(finalOptions));
    }

    async count(hasLogicalDeleted: boolean, options: FindManyOptions | null = {},
                page: number = 1, size: number = 300000
    ): Promise<structPagination | null> {
        await this.ready();

        const finalOptions: FindManyOptions = options !== null ? { ...options } : {};

        // If logical deletion is required, set the where clause (in every alternative of a list of conditions)
        if(hasLogicalDeleted){
            finalOptions.where = notDeleted(finalOptions.where);
        }

        // A real COUNT in the database (before, every row was loaded to count them). Only the
        // conditions count: never skip/take/order, nor the relations to load.
        const total = await this.activeManager().count(this.entityTarget, {
            where: this.withTenantWhere(finalOptions.where),
            withDeleted: finalOptions.withDeleted,
        } as FindManyOptions);

        const pagination: structPagination = {
            total: total,
            page: page,
            size: size,
            total_pages: size > 0 ? Math.ceil(total / size) : 1
        };

        return pagination;
    }



    async findByOptions(hasLogicalDeleted: boolean, isFindAll : boolean = true, options: FindManyOptions | null): Promise<any | undefined> {
        await this.ready();

        // Set up the options for finding the entity
        let finalOptions: FindManyOptions = options !== null ? { ...options } : {};

        // If the entity is supposed to be logical deleted, add the filter for it
        if(hasLogicalDeleted){
            finalOptions.where = {
                ...finalOptions.where,
                is_deleted: 0
            };
        }

        // Multi-tenant: only the organization of the request
        finalOptions = this.withTenantOptions(finalOptions);
       if(!isFindAll){
            return await this.activeManager().findOne(this.entityTarget, finalOptions);
       }else{
            return await this.activeManager().find(this.entityTarget, finalOptions);
       }
    }

    createQueryBuilder(alias: string): SelectQueryBuilder<any> {
        // Multi-tenant: a builder of a tenant entity would not keep to the organization (its where()
        // replaces any condition put here), so it is refused: fail closed
        if (this.tenantColumn() !== null) {
            throw new Error(`createQueryBuilder cannot keep ${entityNameOf(this.entityTarget)} to one organization: ` +
                `use the generic methods, or getRepository().createQueryBuilder() with this.tenantWhere() in its andWhere()`);
        }
        return this.getRepository().createQueryBuilder(alias);
    }


    //*************************************** */
    //   Vectors (MariaDB 11.7+, opt-in)
    //*************************************** */

    /** The metadata of a VECTOR column of the entity (by property name), or an error. */
    protected vectorColumn(propertyName: string): ColumnMetadata {
        const column = this.dataSource.getMetadata(this.entityTarget).findColumnWithPropertyName(propertyName);
        if (!column || String(column.type).toLowerCase() !== "vector") {
            throw new Error(`${String(propertyName)} is not a vector column of ${this.dataSource.getMetadata(this.entityTarget).name}`);
        }
        return column;
    }

    /**
     * The query of findNearest, to run it or to EXPLAIN it:
     *   SELECT ..., VEC_DISTANCE_COSINE(e.col, VEC_FromText(?)) AS distance FROM t e
     *   WHERE <filters> ORDER BY VEC_DISTANCE_COSINE(e.col, VEC_FromText(?)) LIMIT n
     * The vector and every filter value travel as parameters. MariaDB answers this form with the
     * vector index when its DISTANCE is the one asked.
     */
    async buildNearestQuery(options: NearestOptions): Promise<SelectQueryBuilder<any>> {
        await this.ready();

        const column = this.vectorColumn(options.column);
        const dimensions = column.length ? Number(column.length) : null;
        const vectorText = toVectorText(options.vector, dimensions);

        const limit = Number(options.limit ?? 10);
        const maxLimit = options.maxLimit ?? 1000;
        if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) {
            throw new VectorValidationError(`The limit must be an integer between 1 and ${maxLimit}`);
        }

        const alias = "nearest";
        // The column name comes from the entity metadata, never from the request
        const distanceSql = vectorSql(this.dataSource.options.type)
            .distance(`${alias}.${this.dataSource.driver.escape(column.databaseName)}`, ":tenshiNearestVector", options.distance ?? "cosine");

        const query = this.getRepository().createQueryBuilder(alias);
        // Multi-tenant: only the rows of the organization of the request
        const filters = this.withTenantWhere(options.filters);
        if (filters) {
            query.where(filters as any);
        }
        if (options.hasLogicalDeleted && this.hasColumn("is_deleted")) {
            query.andWhere(`${alias}.is_deleted = :tenshiNotDeleted`, { tenshiNotDeleted: 0 });
        }
        return query
            .addSelect(distanceSql, "tenshi_distance")
            .orderBy(distanceSql, "ASC")
            .limit(limit)
            .setParameter("tenshiNearestVector", vectorText);
    }

    /**
     * The [limit] rows nearest to [vector] by the vector [column], with their distance (smaller =
     * nearer), inside the optional [filters] (a TypeORM where, like the route scope).
     */
    async findNearest(options: NearestOptions): Promise<NearestResult[]> {
        const query = await this.buildNearestQuery(options);
        const { entities, raw } = await query.getRawAndEntities();
        return entities.map((entity, index) => ({ entity, distance: Number(raw[index]?.tenshi_distance) }));
    }

    /** Writes one vector with VEC_FromText (the entity may also use vectorTransformer in add/update). */
    async setVector(id: number | string, column: string, vector: number[]): Promise<boolean> {
        await this.ready();
        const metadata = this.vectorColumn(column);
        const vectorText = toVectorText(vector, metadata.length ? Number(metadata.length) : null);
        const update = this.getRepository().createQueryBuilder()
            .update()
            .set({ [metadata.propertyName]: () => vectorSql(this.dataSource.options.type).fromText(":tenshiVector") } as any)
            .where("id = :tenshiId", { tenshiId: id })
            .setParameter("tenshiVector", vectorText);
        // Multi-tenant: only a row of the organization of the request
        const tenant = this.tenantWhere();
        if (tenant !== null) {
            update.andWhere(tenant);
        }
        const result = await update.execute();
        return Number(result.affected ?? 0) > 0;
    }

    /** Reads one vector with VEC_ToText, as number[] (null when the row does not exist). */
    async getVector(id: number | string, column: string): Promise<number[] | null> {
        await this.ready();
        const metadata = this.vectorColumn(column);
        const query = this.getRepository().createQueryBuilder("v")
            .select(vectorSql(this.dataSource.options.type).toText(`v.${this.dataSource.driver.escape(metadata.databaseName)}`), "vector")
            .where("v.id = :tenshiId", { tenshiId: id });
        // Multi-tenant: only a row of the organization of the request
        const tenant = this.tenantWhere();
        if (tenant !== null) {
            query.andWhere(tenant);
        }
        const row = await query.getRawOne();
        return row ? fromVectorValue(row.vector) : null;
    }
}

