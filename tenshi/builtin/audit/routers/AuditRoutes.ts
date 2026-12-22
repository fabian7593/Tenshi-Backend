import { Request, Response, RequestHandler, RequestHandlerBuilder, GenericController, GenericRoutes } from "@TenshiJS/modules/index";
import { AuditLog } from "@TenshiJS/entity/AuditLog";
import HttpAction from "@TenshiJS/helpers/HttpAction";
import { ConstMessagesJson } from "@TenshiJS/consts/Const";
import AuditLogDTO from "@TenshiJS/builtin/audit/dtos/AuditLogDTO";
import { auditFilters } from "@TenshiJS/builtin/audit/validations/AuditFilters";
import { AUDIT_LIST } from "@TenshiJS/generics/CoreListSpecs";

/** Permission module of the audit (only the administrator has it). */

/** The permission of GET /audit (the module AUDIT, function GET_ALL). */
export const AUDIT_READ_PERMISSION = "audit.get_all";

/**
 * GET /audit?person=&topic=&user_id=&actor_id=&action=&entity=&entity_id=&request_id=&security=&from=&to=&page=&size=
 *
 * The audit trail, the newest first, paginated like every get_all (HTTP_REQUEST.PAGE_SIZE,
 * SERVER.MAX_PAGE_SIZE). Needs the permission audit.get_all (requirePermission). Each row says who and on what with
 * their names (AuditNames.ts); ?person= is a part of a name or of an email: what that person did, or was done to their account.
 */
class AuditRoutes extends GenericRoutes {
    constructor() {
        super(new GenericController(AuditLog), "/audit");
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}`, async (req: Request, res: Response) => {
            const filters = auditFilters(req);
            if (filters === null) {
                // A date that is not ISO 8601: say it before checking anything else
                return new HttpAction(res).validationError(ConstMessagesJson.INVALID_QUERY_PARAMS);
            }
            const requestHandler: RequestHandler = new RequestHandlerBuilder(res, req)
                .setAdapter(new AuditLogDTO(req))
                .setMethod("getAuditLogs")
                .setListQuery(AUDIT_LIST)
                .setFilters(filters)
                .requirePermission(AUDIT_READ_PERMISSION)
                .build();

            this.getController().getAll(requestHandler);
        });
    }
}

export default AuditRoutes;
