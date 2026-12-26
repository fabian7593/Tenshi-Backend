/*
    Repository of the logs: the generic repository plus the stored procedure that lists them by
    filters (GetLogsWithFilters, created by the migration of the logs module). PostgreSQL and SQL Server
    have no procedures of Tenshi: they get the same SELECT. The SQL lives here, not in the controller.
*/
import { config } from "@TenshiJS/index";
import { GenericRepository } from "@TenshiJS/modules/index";
import { Log } from "@TenshiJS/entity/Log";
import { DBPersistanceFactory } from "@TenshiJS/persistance/DBPersistanceFactory";
import { executeDatabaseQuery } from "@TenshiJS/persistance/DataBaseHelper/ExecuteQuery";
import { translatedEngine } from "@TenshiJS/persistance/Dialect/EngineConnection";

/** What the procedure selects, for the engines without it. */
const LOGS_SQL = "SELECT id, method, class, type, action, https, message, data, created_date, user_id, ip_address, environment, platform, device_information " +
    "FROM logs WHERE (COALESCE(?, '') = '' OR environment = ?) AND (COALESCE(?, '') = '' OR user_id = ?) AND (COALESCE(?, '') = '' OR type = ?) " +
    "ORDER BY id DESC LIMIT ? OFFSET ?";
/** The most rows without a page, as in the procedure. */
const NO_PAGE = 50000;

export default class LogRepository extends GenericRepository {

    constructor() {
        super(Log);
    }

    /** One page of logs; a filter that is null does not filter. */
    async findByFilters(environment: string | null, userId: string | null, type: string | null, page: number, size: number): Promise<any> {
        const dbAdapter = DBPersistanceFactory.createDBAdapterPersistance(config.DB.TYPE);
        if (translatedEngine(config.DB.TYPE) !== null) {
            const paged = Boolean(size) && Boolean(page);
            const params = [environment, environment, userId, userId, type, type, paged ? size : NO_PAGE, paged ? (page - 1) * size : 0];
            // A CALL answers a list with the rows in its first place
            return [await executeDatabaseQuery(dbAdapter, async (conn) => dbAdapter.executeQuery(conn, LOGS_SQL, params))];
        }
        return executeDatabaseQuery(dbAdapter, async (conn) =>
            dbAdapter.executeQuery(conn, "CALL GetLogsWithFilters(?, ?, ?, ?, ?)", [environment, userId, type, size, page]));
    }
}