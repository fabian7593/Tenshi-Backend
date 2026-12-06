import { Request, Response, NextFunction } from 'express';
import  JWTObject  from 'tenshi/objects/JWTObject';
//Utils & helpers
import Validations  from 'tenshi/helpers/Validations';
import HttpAction from 'tenshi/helpers/HttpAction';

import ConfigManager  from "tenshi/config/ConfigManager";
import { debuggingMessage } from "tenshi/utils/logsUtils";
import DeviceInfo from 'tenshi/objects/DeviceInfo';
import { ConstGeneral, ConstMessages } from "tenshi/consts/Const";
import { clientIpAddress } from 'tenshi/utils/trustedClientIp';
import { isPublicPath, routesOf } from 'tenshi/middlewares/PublicRoutes';
import { isMultiTenant } from 'tenshi/tenancy/Tenancy';
import { runWithTenant } from 'tenshi/tenancy/TenantContext';
import { platformGuard } from 'tenshi/tenancy/PlatformGuard';
import { eventContextOf } from 'tenshi/events/EventContext';
import { inProcessIdentityOf } from 'tenshi/helpers/InProcessRequest';

/**
 * Start Middleware function is the first middleware to be executed in the application.
 * It is responsible for validating the authorization of the request in specific paths.
 *
 * @param {Request} req - The express request object.
 * @param {Response} res - The express response object.
 * @param {NextFunction} next - The next middleware function.
 */
async function StartMiddleware(req : Request, res: Response, next: NextFunction) {

    const config = ConfigManager.getInstance().getConfig();

    // Preflight requests carry no credentials: CORS answers them before this middleware
    if (req.method === 'OPTIONS') {
        return next();
    }
    // Create HttpAction object to handle the response
    const httpExec = new HttpAction(res);

    // Create Validations object to handle the request validation
    const validation = new Validations(req, httpExec);

    // Initialize variables
    let jwtData : JWTObject | null = null;
    let nextMethod = false;

    // The routes of the app, to know which route the path lands on (see PublicRoutes.ts)
    const routes = routesOf(req.app);

    // A request the application makes to itself (a tool of its MCP server) carries an identity the
    // caller already checked; it cannot come from outside (see tenshi/helpers/InProcessRequest.ts)
    const inProcessIdentity = inProcessIdentityOf(req);

    // Check if the request path is excluded from JWT validation (exact route, never a piece of text)
    const isPageOutJwt = inProcessIdentity !== null || isPublicPath(config.HTTP_REQUEST.REQUEST_WITHOUT_JWT, req.path, req.method, routes);

    // Check if the request path is excluded from API Key validation
    const isPageOutApiKey = inProcessIdentity !== null || isPublicPath(config.HTTP_REQUEST.REQUEST_WITHOUT_API_KEY, req.path, req.method, routes);

    if (inProcessIdentity !== null) {
        jwtData = inProcessIdentity;
    }

    // Validate JWT if the request path is not excluded
    if (!isPageOutJwt) {
        jwtData = await validation.validateRequireJWT();

        // If JWT validation fails, send the response and stop the execution
        if (jwtData == null) { 
            nextMethod = false;
            return; 
        } else {
            nextMethod = true;
        }
    } else {
        nextMethod = true;
    }

    // Validate API Key if the request path is not excluded and API Key validation is enabled
    if (config.SERVER.VALIDATE_API_KEY) {
        if (!isPageOutApiKey) {
            if (validation.validateRequireSecretApiKey() === true) {
                nextMethod = true;
            } else {
                nextMethod = false;
                return; 
            }
        }
    }

    // Get the IP address of the request (the visitor's when a trusted server sends it, see trustedClientIp.ts)
    const ipAddress = clientIpAddress(req);

    // Get the device information from the request headers
    const deviceInfo : DeviceInfo | null = getDeviceInfo(req);

    // Set the local variables to be used in all subsequent middleware
    res.locals.jwtData = jwtData;
    res.locals.httpExec = httpExec;
    res.locals.validation = validation;
    res.locals.ipAddress = ipAddress;
    res.locals.deviceInfo = deviceInfo;

    // Multi-tenant: a suspended company and the support visits of the super admin (see tenshi/tenancy/PlatformGuard.ts)
    if (nextMethod && jwtData !== null && inProcessIdentity === null && !isPageOutJwt && await platformGuard(req, httpExec, jwtData)) {
        return;
    }

    // Execute the next middleware if the request can proceed
    if(nextMethod){
        // In multi-tenant mode the rest of the request runs in the organization of its token
        // (GenericRepository keeps the tenant entities to it; none chosen = they refuse to answer)
        if (isMultiTenant()) {
            return runWithTenant(jwtData?.org ?? null, () => next(), eventContextOf(res));
        }
        next();
    }
}



/**
 * Retrieves the device information from the request headers.
 *
 * @param {Request} req - The request object.
 * @return {DeviceInfo | null} The device information object if available, otherwise null.
 */
function getDeviceInfo(req: Request): DeviceInfo | null {
    // Get the device-info header from the request headers
    const deviceInfoHeader = req.headers[ConstGeneral.HEADER_DEVICE_INFO];

    // Check if the device-info header is a string
    if (typeof deviceInfoHeader === 'string') {
        try {
            // Parse the device-info header as JSON
            const deviceInfo: DeviceInfo = JSON.parse(deviceInfoHeader);
            
            // If parsing is successful, return the device information object
            return deviceInfo;
        } catch (error) {
            // If parsing fails, log an error message and return null
            debuggingMessage(ConstMessages.ERROR_PARSING_DEVIDE_INFO + error);
            return null;
        }
    } else {
        // If the device-info header is not a string, return null
        return null;
    }
}


export default StartMiddleware;