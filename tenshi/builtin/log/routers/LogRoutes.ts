/*
    The routes of the log module: add a log and list logs by filters.
*/

import { Request, Response, GenericRoutes,
    RequestHandler, RequestHandlerBuilder } from "@TenshiJS/modules/index";
import { LogDTO, LogController } from '@TenshiJS/builtin/log/index';

class LogRoutes extends GenericRoutes {
    constructor() {
        super(new LogController());
    }

    protected initializeRoutes() {
        this.router.get(`${this.getRouterName()}/get_by_filters`, async (req: Request, res: Response) => {

            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new LogDTO(req))
                                    .setMethod("getLogsByFilter")
                                    .isValidateRole("LOG")
                                    .build();

            // ?environment=&user_id=&type=&page=&size= (before 2.0 the filters were ignored: getAll)
            (this.getController() as LogController).getByFilters(requestHandler);
        });
        
        this.router.post(`${this.getRouterName()}/add`, async (req: Request, res: Response) => {
        
            const requiredBodyList:  Array<string> = 
                                        [req.body.method, req.body.class, 
                                        req.body.message];
        
            const requestHandler : RequestHandler = 
                                    new RequestHandlerBuilder(res,req)
                                    .setAdapter(new LogDTO(req))
                                    .setMethod("insertLog")
                                    .setRequiredFiles(requiredBodyList, ["method", "class", "message"])
                                    .isValidateRole("LOG")
                                    .build();
        
            this.getController().insert(requestHandler);
        });
    }
}
export default LogRoutes;