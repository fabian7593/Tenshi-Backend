import { createHash } from "crypto";
import { EntityManager, FindManyOptions } from "typeorm";
import GenericRepository from "@TenshiJS/generics/Repository/GenericRepository";
import ConfigManager from "@TenshiJS/config/ConfigManager";
import { cacheNamespace, NamespaceOptions } from "@TenshiJS/cache/CacheFactory";
import { currentTransaction, runAfterCommit } from "@TenshiJS/persistance/TransactionScope";
import { structPagination } from "@TenshiJS/objects/BodyResObject";
import { UnitDynamicCentral } from "@TenshiJS/entity/UnitDynamicCentral";

/*
    The repository of the UDC lists with the cache of (tenshi/cache).

    The lists are read far more than they change, so GET /udc/get_all keeps its answers (the rows and
    their count, for each filter and page) in the namespace "udc", for UDC.CACHE_SECONDS (300 by
    default, 0 turns the cache off). Every row that is added, edited or deleted removes the tag "udc"
    after the commit, and moves the stamp "cache:udc" so the other processes of a PM2 cluster forget
    their copy too (with the Redis driver the memory is shared and the stamp is not needed).

    Reads inside a transaction, or through withManager(), never use the cache: they must see their own
    changes.
*/

const UDC_TAG = "udc";

/** How the namespace "udc" is made: it follows its own stamp, so every process of a cluster forgets the lists together. */
export const UDC_CACHE_OPTIONS: NamespaceOptions = { stamp: "cache:udc" };

/** The namespace of the lists (found again by its name on every use, so a restart of the driver is followed). */
function udcCache() {
    return cacheNamespace("udc", UDC_CACHE_OPTIONS);
}

/** Seconds the lists are cached (0 = off). */
function cacheSeconds(): number {
    return ConfigManager.getInstance().getConfig().UDC.CACHE_SECONDS;
}

/** Removes the cached lists, after the commit when it runs inside a transaction. */
async function forgetLists(): Promise<void> {
    if (!runAfterCommit(() => udcCache().invalidateTag(UDC_TAG))) {
        await udcCache().invalidateTag(UDC_TAG);
    }
}

export default class UdcRepository extends GenericRepository {
    /** false in a copy bound to a transaction (withManager): it reads the database */
    private cacheable = true;

    constructor() {
        super(UnitDynamicCentral);
    }

    public withManager(manager: EntityManager): this {
        const copy = super.withManager(manager);
        copy.cacheable = false;
        return copy;
    }

    /** The key of a question: the same filters and page give the same key (a hash, the filters can be long). */
    private keyOf(kind: "rows" | "count", hasLogicalDeleted: boolean, options: FindManyOptions | null, page: number, size: number): string {
        const question = JSON.stringify({ kind, hasLogicalDeleted, options, page, size, tenant: this.tenantWhere() });
        return `${kind}:${createHash("sha256").update(question).digest("hex")}`;
    }

    /** Whether this read may use the cache: it is on, and no transaction is in course. */
    private useCache(): boolean {
        return this.cacheable && cacheSeconds() > 0 && currentTransaction() === null;
    }

    async findAll(hasLogicalDeleted: boolean, options: FindManyOptions | null = {},
                  page: number = 1, size: number = 300000): Promise<any[] | null> {
        if (!this.useCache()) return super.findAll(hasLogicalDeleted, options, page, size);
        return udcCache().wrap(this.keyOf("rows", hasLogicalDeleted, options, page, size), cacheSeconds(),
            () => super.findAll(hasLogicalDeleted, options, page, size), { tags: [UDC_TAG] });
    }

    async count(hasLogicalDeleted: boolean, options: FindManyOptions | null = {},
                page: number = 1, size: number = 300000): Promise<structPagination | null> {
        if (!this.useCache()) return super.count(hasLogicalDeleted, options, page, size);
        return udcCache().wrap(this.keyOf("count", hasLogicalDeleted, options, page, size), cacheSeconds(),
            () => super.count(hasLogicalDeleted, options, page, size), { tags: [UDC_TAG] });
    }

    async add(entity: any): Promise<any> {
        const created = await super.add(entity);
        await forgetLists();
        return created;
    }

    async updateWithChanges(id: number | string, newData: Partial<any>, hasLogicalDeleted: boolean,
                            options: FindManyOptions | null = null): Promise<{ before: any; after: any } | null> {
        const changed = await super.updateWithChanges(id, newData, hasLogicalDeleted, options);
        await forgetLists();
        return changed;
    }

    async remove(id: number | string, options: FindManyOptions | null = null): Promise<any | null> {
        const removed = await super.remove(id, options);
        await forgetLists();
        return removed;
    }

    async removeByOptions(options: FindManyOptions | null): Promise<any> {
        const result = await super.removeByOptions(options);
        await forgetLists();
        return result;
    }

    async logicalRemove(id: number | string, options: FindManyOptions | null = null): Promise<any | null> {
        const removed = await super.logicalRemove(id, options);
        await forgetLists();
        return removed;
    }
}
