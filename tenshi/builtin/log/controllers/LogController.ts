/*
    Controller of the log routes: the generic CRUD of the backend and frontend logs.
*/
import { HttpAction } from "@TenshiJS/index";
import LogRepository from "@TenshiJS/builtin/log/repositories/LogRepository";
import { GenericController, RequestHandler, JWTObject } from "@TenshiJS/modules/index";
import { ConstHTTPRequest } from "@TenshiJS/consts/Const";
import { Log } from "@TenshiJS/entity/Log";
import { textQuery } from "@TenshiJS/helpers/RequestParams";
import { jwtUserId } from "@TenshiJS/generics/Controller/GenericController";

export default  class LogController extends GenericController{

    constructor() {
        super(Log, new LogRepository());
    }

     /**
      * Retrieves logs based on the provided filters and returns them as a success response.
      *
      * @param {RequestHandler} reqHandler - The request handler object.
      * @returns {Promise<any>} A promise that resolves to the success response if the operation is successful.
      */
     async getByFilters(reqHandler: RequestHandler): Promise<any> {
        return this.getService().getAllService(reqHandler, async (jwtData : JWTObject, httpExec: HttpAction, page: number, size: number) => {

            // Get the filters from the query parameters
            // Only texts filter: a repeated one (?type=a&type=b) is a list, and would be one parameter too many for the procedure
            const query = reqHandler.getRequest().query;
            const environment = textQuery(query.environment);
            const userId = textQuery(query.user_id);
            const type = textQuery(query.type, 40);

            try {
                // Execute the action to get all logs with the specified filters
                const entities = await (this.getRepository() as LogRepository).findByFilters(environment, userId, type, page, size);

                // Filter out the OkPacket from the entities
                const data = entities.filter((item: any) => !('affectedRows' in item));

                // Return the success response
                return httpExec.successAction(data, ConstHTTPRequest.GET_ALL_SUCCESS);
            } catch(error : any) {
                // Return the database error response
                return await httpExec.databaseError(error, jwtUserId(jwtData),
                reqHandler.getMethod(), this.getControllerName());
            }
        });
     }
}
