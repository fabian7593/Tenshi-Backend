/*
    Repository of the logs: the generic repository plus the stored procedure that lists them by
    filters (GetLogsWithFilters, created by the migration of the logs module). The SQL lives here, not
    in the controller.
*/
import { config } from "@TenshiJS/index";
import { GenericRepository } from "@TenshiJS/modules/index";
import { Log } from "@TenshiJS/entity/Log";
import { DBPersistanceFactory } from "@TenshiJS/persistance/DBPersistanceFactory";
import { executeDatabaseQuery } from "@TenshiJS/persistance/DataBaseHelper/ExecuteQuery";

export default class LogRepository extends GenericRepository {

    constructor() {
        super(Log);
    }

    /** One page of logs; a filter that is null does not filter. */
    async findByFilters(environment: string | null, userId: string | null, type: string | null, page: number, size: number): Promise<any> {
        const dbAdapter = DBPersistanceFactory.createDBAdapterPersistance(config.DB.TYPE);
        return executeDatabaseQuery(dbAdapter, async (conn) =>
            dbAdapter.executeQuery(conn, "CALL GetLogsWithFilters(?, ?, ?, ?, ?)", [environment, userId, type, size, page]));
    }
}