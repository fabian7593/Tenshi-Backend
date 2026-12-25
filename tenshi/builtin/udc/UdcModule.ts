import { defineModule } from "@TenshiJS/modules/defineModule";
import { coreModuleMigrationsDir } from "@TenshiJS/persistance/MigrationRunner";
import { UnitDynamicCentral } from "@TenshiJS/entity/UnitDynamicCentral";
import { defineCacheNamespace } from "@TenshiJS/cache/CacheFactory";
import UdcRoutes from "@TenshiJS/builtin/udc/routers/UdcRoutes";
import { seedLists } from "@TenshiJS/builtin/udc/services/UdcListService";
import { UDC_CACHE_OPTIONS } from "@TenshiJS/builtin/udc/repositories/UdcRepository";

/**
 * Module udc: simple lists of the application (reasons, categories, regions...). The type of a row
 * is one of the types the modules declare (udcLists, udcTypes) or UDC.TYPES of the configuration.
 */
export const udcModule = defineModule({
    name: "udc",
    version: "2.0.0",
    description: "Simple lists (reasons, categories, regions)",
    enabledByDefault: true,
    routes: () => [new UdcRoutes()],
    entities: [UnitDynamicCentral],
    migrations: [coreModuleMigrationsDir("udc")],
    // The lists are cached: the admin of the cache knows the namespace before its first use
    onLoad: () => defineCacheNamespace("udc", UDC_CACHE_OPTIONS),
    // The options the modules start with, once (a removed one never comes back)
    seed: dataSource => seedLists(dataSource),
    permissions: [{ module: "UNIT_DYNAMIC_CENTRAL", actions: ["CREATE", "UPDATE", "DELETE", "GET_BY_ID", "GET_ALL"], description: "Manage the lists" }],
});
