/*
    Public API of the framework (package main): the configuration, the Express types and the barrels an
    application imports.
*/
//*************************************** */
//              Configuration
//*************************************** */
import ConfigManager from '@TenshiJS/config/ConfigManager';
// Loaded first: tenshi-config.json in development, tenshi-config.prod.json with NODE_ENV=production,
// or the file in TENSHI_CONFIG; then the TENSHI_* environment overrides (see README, Configuration)
const configManager = ConfigManager.getInstance();
export const config = configManager.getConfig();


//*************************************** */
//              IMPORTS
//*************************************** */
//Import general libraries
import 'reflect-metadata';
import { default as express } from 'express';
import { Router, Request, Response, NextFunction } from 'express';
import { default as cors } from 'cors';
import { default as bodyParser } from 'body-parser';
import { debuggingMessage, insertLogBackend, insertLogTracking } from '@TenshiJS/utils/logsUtils';


//*************************************** */
//              EXPORTS
//*************************************** */
export { Router, Request, Response, NextFunction };
export { express, cors, bodyParser };

//Objects
export { default as JWTObject } from '@TenshiJS/objects/JWTObject';

//Utils & helpers
export { default as Validations } from '@TenshiJS/helpers/Validations';
export { default as HttpAction } from '@TenshiJS/helpers/HttpAction';

export { debuggingMessage, insertLogBackend, insertLogTracking };

//The application lives in tenshi/app/App.ts: createApp() builds it (tests, custom servers), TenshiMain()
//also listens. The modules import `config` from this file, so it must not import the routes:
//these wrappers load tenshi/app/App.ts only when they are called.
import type { TenshiAppOptions } from '@TenshiJS/app/App';
export type { TenshiAppOptions };

export async function createApp(options: TenshiAppOptions = {}) {
  return (await import('@TenshiJS/app/App')).createApp(options);
}

export async function TenshiMain(options: TenshiAppOptions = {}) {
  return (await import('@TenshiJS/app/App')).TenshiMain(options);
}

export async function Shutdown(callback?: () => void) {
  return (await import('@TenshiJS/app/App')).Shutdown(callback);
}
