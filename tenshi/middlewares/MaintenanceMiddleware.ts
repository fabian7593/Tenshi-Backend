/*
    Middleware that answers 503 to every route while the maintenance mode is on.
*/
import ConfigManager from 'tenshi/config/ConfigManager';
import { ConstStatusJson } from 'tenshi/consts/Const';
import HttpAction from 'tenshi/helpers/HttpAction';
import { Request, Response, NextFunction } from 'express';

export function MaintenanceMiddleware(req: Request, res: Response, next: NextFunction) {

    const config = ConfigManager.getInstance().getConfig();
    const httpExec = new HttpAction(res);

    if(config.SERVER.IN_MAINTENANCE){
        return httpExec.dynamicError(ConstStatusJson.SERVICE_UNAVAILABLE);
    }
   
    next();
}