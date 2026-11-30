/*
    The entity list the database connection loads: the ones of the enabled modules plus the sample entities
    kept for applications written for Tenshi 1.x.
*/
//*************************************** */
//    The entities of the application
//*************************************** */
// One list for the app (tenshi/app/App.ts) and the CLI (tenshi/cli: setup, migrations), so migration:generate
// compares the database with exactly the entities the app uses. The entities belong to the modules
// (src/appModules.ts): a module that is off and was never installed adds none of its entities.
import { EntitySchema } from 'typeorm';
import { AppConfig } from '@TenshiJS/config/ConfigManager';
import { moduleRegistry } from '@TenshiJS/modules/ModuleRegistry';
import { User } from '@TenshiJS/entity/User';
import { Document } from '@TenshiJS/entity/Document';
import { Notification } from '@TenshiJS/entity/Notification';
import { UnitDynamicCentral } from '@TenshiJS/entity/UnitDynamicCentral';
import { UserNotification } from '@TenshiJS/entity/UserNotification';
import { loadAppModules } from '@TenshiJS/app/Composition';

// The entities come from the registry: the modules of the application must be registered first
loadAppModules();

/** The entities of the sample application (kept for applications written for Tenshi 1.x). */
export const DEFAULT_ENTITIES = [User, Document, Notification, UnitDynamicCentral, UserNotification];

/**
 * The entities of this configuration: those of the core modules and of the modules that are on
 * (the connection also adds the ones of the modules already installed, see TypeORMConnection).
 */
export function applicationEntities(config: AppConfig): Array<Function | string | EntitySchema> {
    return moduleRegistry.entitiesOf(moduleRegistry.modulesToLoad(config));
}
