import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericRoutes } from "@TenshiJS/modules/index";
import CacheController from "@TenshiJS/builtin/cache/controllers/CacheController";

/** Who sees the counters of the cache, and who empties it (the admin gets them). */
export const CACHE_READ_PERMISSION = "cache.read";
export const CACHE_CLEAR_PERMISSION = "cache.clear";

/**
 * The admin of the cache:
 *
 *   GET    /cache/stats                              driver, prefix and the counters of every namespace (cache.read)
 *   DELETE /cache/namespaces/:name                   empties a namespace, in every process of the cluster (cache.clear, audited)
 *   DELETE /cache/namespaces/:name/tags/:tag         removes the entries of one tag of a namespace (cache.clear, audited)
 */
class CacheRoutes extends GenericRoutes {
    constructor() {
        super(new CacheController(), "/cache");
    }

    private handler(req: Request, res: Response, method: string, permission: string): RequestHandler {
        return new RequestHandlerBuilder(res, req).setMethod(method).requirePermission(permission).build();
    }

    protected initializeRoutes() {
        const base = this.getRouterName();
        const controller = () => this.getController() as CacheController;

        this.router.get(`${base}/stats`, (req: Request, res: Response) => controller().stats(this.handler(req, res, "getCacheStats", CACHE_READ_PERMISSION)));
        this.router.delete(`${base}/namespaces/:name`, (req: Request, res: Response) => controller().clear(this.handler(req, res, "clearCacheNamespace", CACHE_CLEAR_PERMISSION)));
        this.router.delete(`${base}/namespaces/:name/tags/:tag`, (req: Request, res: Response) => controller().clear(this.handler(req, res, "clearCacheTag", CACHE_CLEAR_PERMISSION)));
    }
}

export default CacheRoutes;
