//*************************************** */
//    The composition of the application
//*************************************** */
// The framework never imports from src/: the application tells it which modules it has by
// the file src/appModules.ts, which Tenshi finds by this convention (next to tenshi/, in the
// sources and in build/). Importing that file registers the modules; the app, the CLIs, the
// seeds and the tests all load it through here, so they see the same list.
import path from 'path';
import { TenshiModuleDefinition } from '@TenshiJS/modules/defineModule';

/** Where the composition of the application is: <project>/src/appModules (.ts, or .js in build/). */
export const APP_MODULES_FILE = path.resolve(__dirname, '../../src/appModules');

/**
 * Loads src/appModules.ts (the first call registers the modules; the next ones do nothing) and
 * returns the modules of the application, in the order their routes are mounted.
 */
export function loadAppModules(): ReadonlyArray<Readonly<TenshiModuleDefinition>> {
    // A path computed at run time: it is a convention of the project, not an import of the framework
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(APP_MODULES_FILE).APP_MODULES;
}