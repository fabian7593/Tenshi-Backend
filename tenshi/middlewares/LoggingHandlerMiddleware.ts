/*
    Middleware that records each request in the logs when the configuration asks for it.
*/
import { ConstMessagesJson } from 'tenshi/consts/Const';
import { getMessage } from 'tenshi/utils/jsonUtils';
import { insertLogBackend } from 'tenshi/utils/logsUtils';
import { Request, Response, NextFunction } from 'express';
import { formatDate } from 'tenshi/utils/formatDateUtils';
import ConfigManager from 'tenshi/config/ConfigManager';
import { getIpAddress, maskUrlSecrets } from 'tenshi/utils/httpUtils';

export default async function LoggingHandlerMiddleware(req: Request, res: Response, next: NextFunction) {

    try{
        const config = ConfigManager.getInstance().getConfig();
        if(config.LOG.LOG_MIDDLEWARE == true){
            // The URL without its secrets (tokens in the path or in the query)
            const url = maskUrlSecrets(req.originalUrl ?? req.url);
            const ip = getIpAddress(req);

            await insertLogBackend(req.method, "LoggingHandlerMiddleware", `Incomming - METHOD: [${req.method}] - URL: [${url}] - IP: [${ip}] - DATE: [${formatDate(new Date())}]`,
                                    res.statusCode, ConstMessagesJson.LOGGING_MIDDLEWARE, null,
                                    getMessage(ConstMessagesJson.LOGGING_MIDDLEWARE));

            res.on('finish', async ()  => {
                await insertLogBackend(req.method, "LoggingHandlerMiddleware", `Result - METHOD: [${req.method}] - URL: [${url}] - IP: [${ip}] - STATUS: [${res.statusCode}] - DATE: [${formatDate(new Date())}]`,
                    res.statusCode, ConstMessagesJson.LOGGING_MIDDLEWARE, null,
                    getMessage(ConstMessagesJson.LOGGING_MIDDLEWARE));
            });
        }
    }catch(error:any){}

    next();
}
