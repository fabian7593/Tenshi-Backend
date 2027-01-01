
import { Log } from 'tenshi/entity/Log'
import GenericRepository from 'tenshi/generics/Repository/GenericRepository';
import RequestHandler from 'tenshi/generics/RequestHandler/RequestHandler';
import ConfigManager  from "tenshi/config/ConfigManager";
import { getStatus } from 'tenshi/utils/jsonUtils';
import logger from 'tenshi/utils/logger';
import { maskSecretsForLog } from 'tenshi/utils/httpUtils';
import { outsideTransaction, runAfterEnd } from 'tenshi/persistance/TransactionScope';

import { ConstLogs } from "tenshi/consts/Const";

/*
    Logs Utils class is for logs in console for debbuging &
    In Logs for a DB traceabillity for errors, use of information and others

    Nothing sensitive is written: messages and data go through maskSecretsForLog (tokens,
    password hashes and "password=..." values are replaced by "***"). Callers must still
    never pass whole user objects or tokens as data.
*/

// Lengths of the `logs` columns (see tenshi/entity/Log.ts)
const LOG_COLUMN_LIMITS: Array<[keyof Log, number]> = [
    ["method", 200], ["class", 200], ["type", 50], ["action", 100], ["message", 1000],
    ["data", 2500], ["user_id", 200], ["ip_address", 200], ["environment", 200],
    ["platform", 200], ["device_information", 1000],
];

const TRUNCATED_MARK = "...[truncated]";

/**
 * A log that does not fit the columns used to be rejected by the database and lost in silence:
 * every text is masked and cut to its column length instead.
 */
export function fitLogToColumns(log: Log): Log {
    const fitted = Object.assign(new Log(), log);

    for (const [column, max] of LOG_COLUMN_LIMITS) {
        const value = fitted[column];
        if (typeof value !== "string") continue;

        const masked = maskSecretsForLog(value);
        (fitted as any)[column] = masked.length <= max
            ? masked
            : masked.slice(0, max - TRUNCATED_MARK.length) + TRUNCATED_MARK;
    }

    // `https` is an INT column: a text there made the insert fail
    const https = Number(fitted.https);
    fitted.https = fitted.https == null || !Number.isFinite(https) ? null : Math.trunc(https);

    return fitted;
}

export function debuggingMessage(message : any) {
    try{
        const config = ConfigManager.getInstance().getConfig();
        if(config.SERVER.IS_DEBUGGING == true){
            console.log("\n");
            // Errors are shown by their text and stack only: a database error object also holds
            // the query parameters (password hashes, tokens)
            if (message instanceof Error) {
                console.log(maskSecretsForLog(message.stack ?? `${message.name}: ${message.message}`));
            } else {
                console.log(typeof message === "string" ? maskSecretsForLog(message) : message);
            }
        }
    }catch(err){
        logger(ConstLogs.LOG_ERROR, `debuggingMessage: ` + err);
    }

}

export async function insertLogBackend(method: string, className: string, message: string,
                                https: number | null,  type: string | null, userId: string | null,
                                data: string | null)
{
    try{
        const config = ConfigManager.getInstance().getConfig();
        if(config.LOG.LOG_SERVER == true){
            const log = new Log();
            log.method = method;
            log.class = className;
            log.message = message;
            log.https = https;
            log.type = type;
            log.user_id = userId;
            log.data = data;
            log.created_date = new Date();
            log.environment = ConstLogs.BACKEND;
            log.platform = ConstLogs.SERVER;

            await saveLog(log, ConstLogs.BACKEND);
        }
    }catch(err){
        await logger(ConstLogs.LOG_ERROR, `insertLogBackend: ` + err);
    }
}


export async function insertLogTracking(reqHandler: RequestHandler,
                                        message:string, statusCode : string,
                                        data: string | null,
                                        userId: string | null, action: string | null,
                                        ) {
    try{
        const config = ConfigManager.getInstance().getConfig();
        if(config.LOG.LOG_TRACEABILLITY == true){

            const log : Log = new Log();
            log.method = reqHandler.getMethod();
            log.type = statusCode;
            log.action = action;
            log.https = getStatus(statusCode)?.httpStatus ?? null;
            log.message = message;
            log.data = data;
            log.ip_address = reqHandler.getResponse().locals.ipAddress;
            log.api_key_id = typeof reqHandler.getResponse().locals.apiKeyId === "string" ? reqHandler.getResponse().locals.apiKeyId.slice(0, 64) : null;
            log.user_id = userId != null ? String(userId) : null;
            if(reqHandler.getResponse().locals.deviceInfo != null){
                log.environment = reqHandler.getResponse().locals.deviceInfo.environment;
                log.platform = reqHandler.getResponse().locals.deviceInfo.platform;
                log.device_information = JSON.stringify(reqHandler.getResponse().locals.deviceInfo);
            }

            await saveLog(log, ConstLogs.TRACKING);
        }
    }catch(err){
        await logger(ConstLogs.LOG_ERROR, `insertLogTracking: ` + err);
    }
}



/**
 * This function saves a log to the database and file, if the settings in the config file
 * allow it.
 *
 * @param {Log} log - The log object to be saved.
 * @param {string} title - The title of the log.
 * @return {Promise<void>} Promise that resolves when the log is saved.
 */
async function saveLog(log: Log, title: string) {
    try{
        const config = ConfigManager.getInstance().getConfig();
        const fitted = fitLogToColumns(log);

        // If the setting in the config file allows it, save the log to the database.
        // Always outside a transaction in course: the log of an error must stay when the
        // transaction rolls back (see tenshi/persistance/TransactionScope.ts). It is written when
        // the transaction ended: a second connection in the middle of it could stop the process
        if(config.LOG.LOG_DATABASE == true){
            const write = async () => {
                const genericRepository = new GenericRepository(Log);
                await genericRepository.ready();
                await genericRepository.add(fitted);
            };
            if(!runAfterEnd(() => write().catch(debuggingMessage))) await outsideTransaction(write);
        }

        // If the setting in the config file allows it, save the log to a file.
        if(config.LOG.LOG_FILE == true){
            // Call the logger function to save the log to a file.
            // The logger function takes two parameters: the title of the log and
            // the log object, converted to a JSON string.
            await logger(title, JSON.stringify(fitted));
        }
    }catch(error){
       debuggingMessage(error);
    }
 }


